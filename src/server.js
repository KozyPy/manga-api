import Fastify from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";

import { Cache, TTL } from "./cache.js";
import { health, request } from "./http.js";
import { adapters, adapterList, getAdapter, describeSources, splitId, contentSources } from "./registry.js";
import { mergeAll } from "./dedupe.js";
import { envelope } from "./schema.js";
import { proxify, proxyEnabled, isProxyable, allowedHosts, proxyBase } from "./images.js";

const VERSION = "1.0.0";
const cache = new Cache();

/**
 * Route known image CDN URLs through the Cloudflare Worker proxy (see
 * worker/src/index.js). The API itself never serves image bytes, so bandwidth
 * on Render/Vercel stays small.
 */
function withProxiedImages(payload) {
  if (!proxyEnabled()) return payload;

  const fix = (url) => (typeof url === "string" ? proxify(url) : url);

  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      const out = {};
      for (const [key, value] of Object.entries(node)) {
        if (key === "poster" && value && typeof value === "object") {
          out.poster = { small: fix(value.small), medium: fix(value.medium), large: fix(value.large) };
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

export function buildServer(opts = {}) {
  const app = Fastify({ logger: opts.logger ?? { level: process.env.LOG_LEVEL ?? "info" }, trustProxy: true });

  app.register(cors, { origin: true });
  app.register(rateLimit, {
    max: num(process.env.RATE_LIMIT_MAX, 120),
    timeWindow: "1 minute",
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
      cache: cache.stats(),
      upstream: health(),
    }),
  });

  app.get("/v1/sources", {
    schema: { tags: ["meta"], summary: "List adapters and their capabilities" },
    handler: async () => envelope(describeSources(), { count: adapterList.length }),
  });

  // ------------------------------------------------------------- catalog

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

          return envelope(withProxiedImages(mergeAll(merged).slice(0, limit)), {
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

        return envelope(withProxiedImages(value), { source, cached, took_ms: tookMs, count: value.length });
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
          return envelope(withProxiedImages(value), { source, cached, took_ms: tookMs, count: value.length });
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

        return envelope(withProxiedImages(mergeAll(merged).slice(0, limit)), { source: "all", perSource, query: q });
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
        return envelope(withProxiedImages(value), { source, cached, took_ms: tookMs });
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
        return envelope(withProxiedImages(value), { source, cached, took_ms: tookMs });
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
        return envelope(withProxiedImages(value), { source, cached, took_ms: tookMs, count: value.length });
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
        return envelope(withProxiedImages({ pages: value, count: value.length }), { source, cached, took_ms: tookMs });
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
        return envelope(withProxiedImages(deduped), { source: "aggregate", perSource, count: deduped.length });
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
