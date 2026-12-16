import Fastify from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import compress from "@fastify/compress";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";

import { Cache, TTL } from "./cache.js";
import { health, request } from "./http.js";
import { adapters, adapterList, getAdapter, describeSources, splitId, contentSources } from "./registry.js";
import { mergeAll } from "./dedupe.js";
import { envelope } from "./schema.js";
import { proxify, proxyMode, isProxyable, allowedHosts, refererFor } from "./images.js";
import { checkHosts } from "./imageHealth.js";
import { resolveReadable } from "./resolve.js";

const VERSION = "1.0.0";
const cache = new Cache();

/** Image bytes live in a smaller, separate cache so they cannot evict API data. */
const IMAGE_TTL = 24 * 60 * 60_000;
const imageCache = new Cache({
  maxEntries: 400,
  maxBytes: 48 * 1024 * 1024,
  sizeOf: (value) => value.buffer?.length ?? 0,
});

/** Run at most `limit` async jobs at once; the rest queue. */
function createLimiter(limit) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= limit || !queue.length) return;
    active += 1;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => {
      active -= 1;
      next();
    });
  };
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
}

/** Image CDN connections are managed explicitly, not by the scrape bucket. */
const imageLimit = createLimiter(16);

/**
 * Fetch one image through the CDN with the source's referer. Images are slow
 * (often 3-20s TTFB on these CDNs), so one patient attempt beats two attempts
 * that burn twice the wall clock before surfacing an error.
 */
async function fetchImage(raw) {
  const referer = refererFor(raw);
  const buffer = await imageLimit(() =>
    request(raw, {
      as: "buffer",
      retries: 0,
      timeout: 30_000,
      // Image CDNs are not scrape targets; the HTML rate limiter would
      // serialise a whole chapter behind 3 req/s.
      rateLimited: false,
      headers: {
        accept: "image/avif,image/webp,image/png,image/jpeg,*/*",
        ...(referer ? { referer } : {}),
      },
    }),
  );
  return { buffer, contentType: sniffImageType(buffer, raw) };
}

/**
 * Warm the image cache for a chapter that was just requested. The reader asks
 * for page bytes a moment after it learns the URLs; fetching them here, without
 * the browser's 6-connections-per-origin limit, means those requests hit cache.
 */
function warmImages(urls, max = 20) {
  if (proxyMode() !== "local") return;
  // Serverless instances freeze after responding, so background warming there
  // would be killed mid-flight; the browser's own image requests do the work.
  if (process.env.VERCEL) return;
  for (const raw of urls.slice(0, max)) {
    if (!isProxyable(raw) || imageCache.get(`img:${raw}`)) continue;
    imageCache.wrap(`img:${raw}`, IMAGE_TTL, () => fetchImage(raw)).catch(() => {});
  }
}

/**
 * Rewrite upstream image URLs into whatever proxy the current mode uses:
 * the Cloudflare Worker in production (mode "worker"), this API's own
 * /v1/image endpoint during local development (mode "local"), or nothing.
 */
function withProxiedImages(payload, apiBase = "") {
  if (proxyMode() === "off") return payload;

  const fix = (url) => (typeof url === "string" ? proxify(url, apiBase) : url);

  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      const out = {};
      for (const [key, value] of Object.entries(node)) {
        if (key === "poster" && value && typeof value === "object") {
          out.poster = { small: fix(value.small), medium: fix(value.medium), large: fix(value.large) };
        } else if ((key === "banner" || key === "cover" || key === "image") && typeof value === "string") {
          out[key] = fix(value);
        } else if (key === "pages" && Array.isArray(value)) {
          out.pages = value.map(fix);
        } else {
          out[key] = walk(value);
        }
      }
      return out;
    }
    return node;
  };

  return walk(payload);
}

/** Origin of this API, used to build local-mode image URLs. */
function originOf(req) {
  const proto = String(req.headers["x-forwarded-proto"] ?? req.protocol ?? "http").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost").split(",")[0].trim();
  return `${proto}://${host}`;
}

/** Magic-byte sniff first, URL extension second (CDNs sometimes omit / lie). */
function sniffImageType(buffer, url) {
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return "image/png";
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xd8) return "image/jpeg";
  if (buffer.length >= 3 && buffer.toString("ascii", 0, 3) === "GIF") return "image/gif";
  return guessImageType(url);
}

function guessImageType(url) {
  const ext = String(url).split("?")[0].split(".").pop()?.toLowerCase();
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  if (ext === "avif") return "image/avif";
  return "application/octet-stream";
}

/** Turn any thrown error into a consistent error envelope. */
function fail(reply, err) {
  const status = err?.statusCode ?? err?.status ?? 500;
  const code = err?.code ?? (status === 500 ? "internal_error" : "request_failed");
  if (status >= 500) reply.log.error({ err }, "request failed");
  return reply.code(status).send({
    data: null,
    meta: { error: { code, message: err?.message ?? "Unexpected error" } },
  });
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function csv(value) {
  if (value === undefined || value === null || value === "") return [];
  return String(value)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Run a task against one adapter with cache + error isolation. */
async function cachedCall({ source, key, ttl, task }) {
  const started = Date.now();
  const { value, cached } = await cache.wrap(`${source}:${key}`, ttl, task);
  return { value, cached, tookMs: Date.now() - started };
}

export async function buildServer(opts = {}) {
  const app = Fastify({ logger: opts.logger ?? { level: process.env.LOG_LEVEL ?? "info" }, trustProxy: true });

  // "*" lets a CDN (Vercel Edge) cache one response for every origin.
  app.register(cors, { origin: process.env.CORS_ORIGIN === "*" ? "*" : true });
  app.register(rateLimit, {
    max: num(process.env.RATE_LIMIT_MAX, 120),
    timeWindow: "1 minute",
  });
  // JSON payloads (browse/latest/chapters) compress ~85%; images are already
  // compressed binary and are skipped by content-type.
  // Must be awaited: the plugin wires per-route compression through onRoute,
  // so routes declared before it finishes loading would stay uncompressed.
  await app.register(compress, { global: true, threshold: 1024 });

  // Let the browser reuse recent GET responses (back/forward, tab switches).
  app.addHook("onSend", async (req, reply, payload) => {
    if (req.method === "GET" && reply.statusCode === 200 && !reply.getHeader("cache-control")) {
      reply.header("cache-control", "public, max-age=30, s-maxage=30, stale-while-revalidate=300");
    }
    return payload;
  });

  app.register(swagger, {
    openapi: {
      info: {
        title: "MangaShelf API",
        description:
          "One clean, normalized schema over several public manga sources. Chapter and page data comes from scraped sources; AniList and Kitsu provide metadata enrichment.",
        version: VERSION,
        license: { name: "MIT" },
      },
      servers: [{ url: "/" }],
      tags: [
        { name: "meta", description: "Service information" },
        { name: "catalog", description: "Listings, search, genres" },
        { name: "manga", description: "Title detail" },
        { name: "chapters", description: "Chapter lists and page images" },
      ],
    },
  });

  app.register(swaggerUi, { routePrefix: "/docs" });

  app.setErrorHandler((err, _req, reply) => fail(reply, err));

  // ---------------------------------------------------------------- meta

  app.get("/health", {
    schema: { tags: ["meta"], summary: "Liveness + upstream breaker state" },
    handler: async () => ({
      status: "ok",
      version: VERSION,
      uptime_s: Math.round(process.uptime()),
      image_proxy: {
        mode: proxyMode(),
        // Never leak the worker hostname; just say whether one is configured.
        worker_configured: Boolean(process.env.IMAGE_PROXY_BASE),
      },
      cache: cache.stats(),
      upstream: health(),
    }),
  });

  app.get("/v1/image", {
    schema: {
      tags: ["meta"],
      summary: "Local-only image proxy (dev). Production uses the Cloudflare Worker instead.",
      querystring: {
        type: "object",
        required: ["url"],
        properties: { url: { type: "string", description: "Absolute image URL from a known source CDN" } },
      },
    },
    handler: async (req, reply) => {
      // In production this route stays shut: image bytes must come from the
      // Cloudflare Worker so Render/Vercel egress is not spent on them.
      if (proxyMode() !== "local") {
        return reply.code(404).send({
          data: null,
          meta: {
            error: {
              code: "image_proxy_disabled",
              message:
                proxyMode() === "worker"
                  ? "Images are served by the configured Cloudflare Worker; this route is off."
                  : "Local image proxy is disabled in production. Set IMAGE_PROXY_BASE to your Cloudflare Worker.",
            },
          },
        });
      }

      const raw = String(req.query?.url ?? "");
      if (!/^https?:\/\//i.test(raw)) {
        return reply.code(400).send({ data: null, meta: { error: { code: "invalid_url", message: "url must be absolute" } } });
      }
      if (!isProxyable(raw)) {
        return reply.code(403).send({
          data: null,
          meta: {
            error: {
              code: "host_not_allowed",
              message: `Only these image hosts are proxied: ${allowedHosts().join(", ")}`,
            },
          },
        });
      }

      const key = `img:${raw}`;
      const hit = imageCache.get(key);
      if (hit) {
        return reply
          .header("content-type", hit.contentType)
          .header("cache-control", "public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400, immutable")
          .header("x-cache", "HIT")
          .send(hit.buffer);
      }

      try {
        // Single-flight: concurrent requests for the same image (prefetch plus
        // the browser) share one upstream fetch instead of racing.
        const { value } = await imageCache.wrap(key, IMAGE_TTL, () => fetchImage(raw));

        return reply
          .header("content-type", value.contentType)
          .header("cache-control", "public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400, immutable")
          .header("x-cache", "MISS")
          .send(value.buffer);
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  app.get("/v1/image-hosts", {
    schema: {
      tags: ["meta"],
      summary: "Probe each image CDN and report reachability",
      querystring: {
        type: "object",
        properties: { force: { type: "boolean", default: false, description: "Bypass the 10 minute result cache" } },
      },
    },
    handler: async (req, reply) => {
      try {
        const result = await checkHosts({ force: Boolean(req.query?.force) });
        return envelope(result, { source: "probe", cached: !req.query?.force });
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  app.get("/v1/sources", {
    schema: { tags: ["meta"], summary: "List adapters and their capabilities" },
    handler: async () => envelope(describeSources(), { count: adapterList.length }),
  });

  // ------------------------------------------------------------- catalog

  /**
   * Paginated catalog browse for the web client. Backed by AniList because it
   * is the only source with a filterable, paginated, CORS-friendly catalog;
   * chapter/page data still comes from the scraped sources via /chapters.
   */
  app.get("/v1/browse", {
    schema: {
      tags: ["catalog"],
      summary: "Paginated, filterable catalog browse",
      querystring: {
        type: "object",
        properties: {
          page: { type: "integer", default: 1 },
          perPage: { type: "integer", default: 24 },
          type: { type: "string", enum: ["manhwa", "manhua", "manga", "one_shot"] },
          genres: { type: "string", description: "Comma separated genre names" },
          status: { type: "string" },
          sort: { type: "string", default: "popularity" },
          search: { type: "string" },
          year: { type: "integer" },
          source: { type: "string", default: "anilist" },
        },
      },
    },
    handler: async (req, reply) => {
      try {
        const source = req.query?.source ?? "anilist";
        const adapter = getAdapter(source);
        if (!adapter.capabilities.browse) {
          return reply.code(400).send({
            data: null,
            meta: { error: { code: "unsupported", message: `${source} has no browse` } },
          });
        }

        const options = {
          page: Math.max(1, num(req.query?.page, 1)),
          perPage: Math.min(num(req.query?.perPage, 24), 50),
          type: req.query?.type,
          genres: csv(req.query?.genres),
          status: req.query?.status,
          sort: req.query?.sort ?? "popularity",
          search: req.query?.search,
          year: req.query?.year ? num(req.query.year, null) : null,
        };

        const key = `browse:${JSON.stringify(options)}`;
        const { value, cached, tookMs } = await cachedCall({
          source,
          key,
          ttl: TTL.search,
          task: () => adapter.browse(options),
        });

        return envelope(
          { items: withProxiedImages(value.items, originOf(req)), page: value.page },
          { source, cached, took_ms: tookMs, count: value.items.length },
        );
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  app.get("/v1/latest", {
    schema: {
      tags: ["catalog"],
      summary: "Recently released chapters (site-wide)",
      querystring: {
        type: "object",
        properties: { limit: { type: "integer", default: 60 } },
      },
    },
    handler: async (req, reply) => {
      try {
        const limit = Math.min(num(req.query?.limit, 60), 120);
        const capable = contentSources.filter((a) => a.capabilities.latest);
        if (!capable.length) {
          return reply.code(400).send({
            data: null,
            meta: { error: { code: "unsupported", message: "No source exposes a latest feed" } },
          });
        }

        const settled = await Promise.allSettled(
          capable.map((a) =>
            cachedCall({
              source: a.id,
              key: `latest:${limit}`,
              ttl: TTL.search,
              task: () => a.latest({ limit }),
            }).then((r) => r.value),
          ),
        );

        // `latest` items are { manga, chapter } pairs, not manga records, so
        // they are not passed through mergeAll. Dedupe by chapter id instead.
        const seen = new Set();
        const results = [];
        const perSource = {};
        settled.forEach((res, i) => {
          const id = capable[i].id;
          if (res.status === "fulfilled") {
            perSource[id] = res.value.length;
            for (const item of res.value) {
              const key = item.chapter?.id ?? item.chapter?.url;
              if (key && seen.has(key)) continue;
              if (key) seen.add(key);
              results.push(item);
            }
          } else {
            perSource[id] = { error: String(res.reason?.message ?? res.reason) };
          }
        });

        return envelope(withProxiedImages(results.slice(0, limit), originOf(req)), {
          source: "all",
          perSource,
          count: results.length,
        });
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  app.get("/v1/trending", {
    schema: {
      tags: ["catalog"],
      summary: "Trending titles from one source or merged across all",
      querystring: {
        type: "object",
        properties: {
          source: { type: "string", default: "mangafire" },
          days: { type: "integer", default: 1 },
          limit: { type: "integer", default: 30 },
          excludeGenres: { type: "string", description: "Comma separated genre ids" },
          includeGenres: { type: "string", description: "Comma separated genre ids" },
        },
      },
    },
    handler: async (req, reply) => {
      try {
        const { source = "mangafire" } = req.query;
        const days = num(req.query.days, 1);
        const limit = Math.min(num(req.query.limit, 30), 100);
        const excludeGenres = csv(req.query.excludeGenres);
        const includeGenres = csv(req.query.includeGenres);

        if (source === "all") {
          const capable = contentSources.filter((a) => a.capabilities.trending);
          const results = await Promise.allSettled(
            capable.map((a) =>
              cachedCall({
                source: a.id,
                key: `trending:${days}:${limit}:${excludeGenres.join("-")}`,
                ttl: TTL.trending,
                task: () => a.trending({ days, limit, excludeGenres, includeGenres }),
              }).then((r) => r.value),
            ),
          );

          const merged = [];
          const perSource = {};
          results.forEach((res, i) => {
            const id = capable[i].id;
            if (res.status === "fulfilled") {
              perSource[id] = res.value.length;
              merged.push(...res.value);
            } else {
              perSource[id] = { error: String(res.reason?.message ?? res.reason) };
            }
          });

          return envelope(withProxiedImages(mergeAll(merged).slice(0, limit), originOf(req)), {
            source: "all",
            perSource,
            cached: false,
            took_ms: 0,
          });
        }

        const adapter = getAdapter(source);
        if (!adapter.capabilities.trending) {
          return reply.code(400).send({
            data: null,
            meta: { error: { code: "unsupported", message: `${source} has no trending feed` } },
          });
        }

        const { value, cached, tookMs } = await cachedCall({
          source,
          key: `trending:${days}:${limit}:${excludeGenres.join("-")}:${includeGenres.join("-")}`,
          ttl: TTL.trending,
          task: () => adapter.trending({ days, limit, excludeGenres, includeGenres }),
        });

        return envelope(withProxiedImages(value, originOf(req)), { source, cached, took_ms: tookMs, count: value.length });
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  app.get("/v1/search", {
    schema: {
      tags: ["catalog"],
      summary: "Search across one source or all searchable sources",
      querystring: {
        type: "object",
        required: ["q"],
        properties: {
          q: { type: "string", minLength: 1 },
          source: { type: "string", default: "all" },
          limit: { type: "integer", default: 20 },
        },
      },
    },
    handler: async (req, reply) => {
      try {
        const q = String(req.query.q ?? "").trim();
        if (!q) {
          return reply.code(400).send({ data: null, meta: { error: { code: "missing_query", message: "q is required" } } });
        }
        const limit = Math.min(num(req.query.limit, 20), 50);
        const source = req.query.source ?? "all";

        if (source !== "all") {
          const adapter = getAdapter(source);
          if (!adapter.capabilities.search) {
            return reply.code(400).send({
              data: null,
              meta: { error: { code: "unsupported", message: `${source} has no search` } },
            });
          }
          const { value, cached, tookMs } = await cachedCall({
            source,
            key: `search:${q}:${limit}`,
            ttl: TTL.search,
            task: () => adapter.search({ q, limit }),
          });
          return envelope(withProxiedImages(value, originOf(req)), { source, cached, took_ms: tookMs, count: value.length });
        }

        const capable = adapterList.filter((a) => a.capabilities.search);
        const settled = await Promise.allSettled(
          capable.map((a) =>
            cachedCall({
              source: a.id,
              key: `search:${q}:${limit}`,
              ttl: TTL.search,
              task: () => a.search({ q, limit }),
            }).then((r) => r.value),
          ),
        );

        const merged = [];
        const perSource = {};
        settled.forEach((res, i) => {
          const id = capable[i].id;
          if (res.status === "fulfilled") {
            perSource[id] = res.value.length;
            merged.push(...res.value);
          } else {
            perSource[id] = { error: String(res.reason?.message ?? res.reason) };
          }
        });

        return envelope(withProxiedImages(mergeAll(merged).slice(0, limit), originOf(req)), { source: "all", perSource, query: q });
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  app.get("/v1/genres", {
    schema: { tags: ["catalog"], summary: "Genre/theme taxonomy from a source" },
    handler: async (req, reply) => {
      try {
        const source = req.query?.source ?? "mangafire";
        const adapter = getAdapter(source);
        if (!adapter.capabilities.genres) {
          return reply.code(400).send({
            data: null,
            meta: { error: { code: "unsupported", message: `${source} exposes no genre taxonomy` } },
          });
        }
        const { value, cached, tookMs } = await cachedCall({
          source,
          key: "genres",
          ttl: TTL.meta,
          task: () => adapter.genres(),
        });
        return envelope(withProxiedImages(value, originOf(req)), { source, cached, took_ms: tookMs });
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  // --------------------------------------------------------------- manga

  app.get("/v1/manga/:source/:id", {
    schema: {
      tags: ["manga"],
      summary: "Title detail",
      params: {
        type: "object",
        required: ["source", "id"],
        properties: {
          source: { type: "string" },
          id: { type: "string", description: "Source id or slug" },
        },
      },
    },
    handler: async (req, reply) => {
      try {
        const { source, id } = req.params;
        const adapter = getAdapter(source);
        if (!adapter.capabilities.detail) {
          return reply.code(400).send({
            data: null,
            meta: { error: { code: "unsupported", message: `${source} cannot serve detail without a token` } },
          });
        }
        const { value, cached, tookMs } = await cachedCall({
          source,
          key: `manga:${id}`,
          ttl: TTL.manga,
          task: () => adapter.getManga({ id, slug: id }),
        });
        return envelope(withProxiedImages(value, originOf(req)), { source, cached, took_ms: tookMs });
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  /**
   * Find which readable sources carry this title. The catalog (AniList) has
   * metadata; reading sites have chapters. This bridges the two so the web
   * client can show a source picker on a catalog entry.
   */
  app.get("/v1/resolve/:source/:id", {
    schema: {
      tags: ["manga"],
      summary: "Resolve a title onto sources that can serve chapters",
      params: {
        type: "object",
        required: ["source", "id"],
        properties: { source: { type: "string" }, id: { type: "string" } },
      },
    },
    handler: async (req, reply) => {
      try {
        const { source, id } = req.params;
        const adapter = getAdapter(source);
        if (!adapter.capabilities.detail) {
          return reply.code(400).send({
            data: null,
            meta: { error: { code: "unsupported", message: `${source} cannot load detail` } },
          });
        }

        const { value: record, cached: detailCached } = await cachedCall({
          source,
          key: `manga:${id}`,
          ttl: TTL.manga,
          task: () => adapter.getManga({ id, slug: id }),
        });

        const resolved = await resolveReadable(record);

        return envelope(
          withProxiedImages(
            {
              manga: record,
              readable: resolved.sources,
            },
            originOf(req),
          ),
          { source, cached: detailCached, count: resolved.sources.length },
        );
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  app.get("/v1/manga/:source/:id/chapters", {
    schema: {
      tags: ["chapters"],
      summary: "Chapter list",
      params: {
        type: "object",
        required: ["source", "id"],
        properties: { source: { type: "string" }, id: { type: "string" } },
      },
    },
    handler: async (req, reply) => {
      try {
        const { source, id } = req.params;
        const adapter = getAdapter(source);
        if (!adapter.capabilities.chapters) {
          return reply.code(400).send({
            data: null,
            meta: { error: { code: "unsupported", message: `${source} has no chapter list` } },
          });
        }
        const { value, cached, tookMs } = await cachedCall({
          source,
          key: `chapters:${id}`,
          ttl: TTL.chapters,
          task: () => adapter.getChapters({ id, slug: id }),
        });
        return envelope(withProxiedImages(value, originOf(req)), { source, cached, took_ms: tookMs, count: value.length });
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  // -------------------------------------------------------------- chapter

  app.get("/v1/chapter/:source/:id", {
    schema: {
      tags: ["chapters"],
      summary: "Page images for one chapter",
      params: {
        type: "object",
        required: ["source", "id"],
        properties: {
          source: { type: "string" },
          id: { type: "string", description: "Chapter path or id (URL-encode slashes)" },
        },
      },
    },
    handler: async (req, reply) => {
      try {
        const { source, id } = req.params;
        const adapter = getAdapter(source);
        if (!adapter.capabilities.pages) {
          return reply.code(400).send({
            data: null,
            meta: { error: { code: "unsupported", message: `${source} has no page images` } },
          });
        }
        const chapterPath = decodeURIComponent(id);
        const { value, cached, tookMs } = await cachedCall({
          source,
          key: `pages:${chapterPath}`,
          ttl: TTL.pages,
          task: () => adapter.getPages({ chapterPath }),
        });
        warmImages(Array.isArray(value) ? value : []);
        return envelope(withProxiedImages({ pages: value, count: value.length }, originOf(req)), { source, cached, took_ms: tookMs });
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  // ------------------------------------------------------------ aggregate

  app.get("/v1/aggregate/trending", {
    schema: {
      tags: ["catalog"],
      summary: "Merged trending across every content source, deduplicated",
      querystring: {
        type: "object",
        properties: { limit: { type: "integer", default: 30 }, days: { type: "integer", default: 1 } },
      },
    },
    handler: async (req, reply) => {
      try {
        const limit = Math.min(num(req.query?.limit, 30), 100);
        const days = num(req.query?.days, 1);
        const capable = contentSources.filter((a) => a.capabilities.trending);

        const settled = await Promise.allSettled(
          capable.map((a) =>
            cachedCall({
              source: a.id,
              key: `trending:${days}:${limit}`,
              ttl: TTL.trending,
              task: () => a.trending({ days, limit }),
            }).then((r) => r.value),
          ),
        );

        const merged = [];
        const perSource = {};
        settled.forEach((res, i) => {
          const id = capable[i].id;
          if (res.status === "fulfilled") {
            perSource[id] = res.value.length;
            merged.push(...res.value);
          } else {
            perSource[id] = { error: String(res.reason?.message ?? res.reason) };
          }
        });

        const deduped = mergeAll(merged).slice(0, limit);
        return envelope(withProxiedImages(deduped, originOf(req)), { source: "aggregate", perSource, count: deduped.length });
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  // ------------------------------------------------------------ passthrough

  app.get("/v1/raw/mangafire/*", {
    schema: { tags: ["meta"], summary: "Raw MangaFire API passthrough (public routes only)" },
    handler: async (req, reply) => {
      try {
        const path = req.params["*"] ?? "";
        const { request } = await import("./http.js");
        const json = await request(`https://mangafire.to/api/${path}`, {
          as: "json",
          headers: { accept: "application/json, text/plain, */*", referer: "https://mangafire.to/" },
        });
        return envelope(json, { source: "mangafire", raw: true });
      } catch (err) {
        return fail(reply, err);
      }
    },
  });

  return app;
}
