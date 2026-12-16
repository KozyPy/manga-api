/**
 * MangaShelf image proxy — Cloudflare Worker.
 *
 * Why a Worker: the API runs on Render/Vercel where egress bandwidth is billed
 * and capped. Images are the heaviest part of a manga API, so they are served
 * from Cloudflare's edge instead, with the Referer each source CDN requires.
 *
 * Routes:
 *   GET /img?url=<absolute image url>
 *   GET /health
 *
 * Deploy:
 *   cd worker && npx wrangler deploy
 */

const REFERERS = {
  "cdn.readdetectiveconan.com": "https://mangapill.com/",
  "cdn.asurascans.com": "https://asuracomic.net/",
  // MangaBuddy moved to comizy.io; the old mangabuddy.com referer now gets a
  // Cloudflare 403 from these CDNs.
  "rx.comizy.io": "https://comizy.io/",
  "cmzcdna.site": "https://comizy.io/",
  "cmzcdnb.site": "https://comizy.io/",
  "s.mfcdn.nl": "https://mangafire.to/",
  "comizy.io": "https://comizy.io/",
};

const EDGE_TTL = 60 * 60 * 24 * 30; // 30 days
const MAX_BYTES = 25 * 1024 * 1024;

function guessType(url) {
  const ext = String(url).split("?")[0].split(".").pop()?.toLowerCase();
  switch (ext) {
    case "png": return "image/png";
    case "jpg":
    case "jpeg": return "image/jpeg";
    case "webp": return "image/webp";
    case "gif": return "image/gif";
    case "avif": return "image/avif";
    case "svg": return "image/svg+xml";
    default: return "application/octet-stream";
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
    },
  });
}

/** Exact host or any subdomain of an allowlisted domain. */
function refererFor(host) {
  if (REFERERS[host]) return REFERERS[host];
  for (const [allowed, referer] of Object.entries(REFERERS)) {
    if (host.endsWith(`.${allowed}`)) return referer;
  }
  return null;
}

async function handleImage(url, request, ctx) {
  let target;
  try {
    target = new URL(url);
  } catch {
    return json({ error: "invalid_url", message: "url must be absolute" }, 400);
  }

  if (target.protocol !== "https:" && target.protocol !== "http:") {
    return json({ error: "invalid_scheme" }, 400);
  }

  const referer = refererFor(target.host);
  if (!referer) {
    return json(
      {
        error: "host_not_allowed",
        message: "This host is not in the image allowlist.",
        allowed: Object.keys(REFERERS),
      },
      403,
    );
  }

  const cache = caches.default;
  const cacheKey = new Request(`https://img-cache.internal/${encodeURIComponent(url)}`, { method: "GET" });

  const hit = await cache.match(cacheKey);
  if (hit) {
    const res = new Response(hit.body, hit);
    res.headers.set("x-cache", "HIT");
    return res;
  }

  const upstream = await fetch(target.toString(), {
    method: "GET",
    headers: {
      // The whole point: browsers cannot send this cross-origin.
      referer,
      accept: "image/avif,image/webp,image/apng,image/png,image/jpeg,image/*,*/*;q=0.8",
      "user-agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "accept-language": "en-US,en;q=0.9",
    },
    redirect: "follow",
    cf: { cacheTtl: EDGE_TTL, cacheEverything: true },
  });

  if (!upstream.ok) {
    return json(
      { error: "upstream_error", status: upstream.status, host: target.host },
      upstream.status === 404 ? 404 : 502,
    );
  }

  const declared = Number(upstream.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) {
    return json({ error: "too_large", bytes: declared, max: MAX_BYTES }, 413);
  }

  const contentType = upstream.headers.get("content-type") ?? "";
  if (contentType.includes("text/html")) {
    // CDNs answer hotlink blocks with an HTML error page; do not pass that on.
    return json({ error: "blocked_upstream", message: "Upstream returned HTML instead of an image" }, 502);
  }

  const body = await upstream.arrayBuffer();
  if (body.byteLength > MAX_BYTES) {
    return json({ error: "too_large", bytes: body.byteLength, max: MAX_BYTES }, 413);
  }

  const headers = new Headers({
    "content-type": contentType.startsWith("image/") ? contentType : guessType(target.toString()),
    "content-length": String(body.byteLength),
    "cache-control": `public, max-age=${EDGE_TTL}, immutable`,
    "access-control-allow-origin": "*",
    "cross-origin-resource-policy": "cross-origin",
    "x-cache": "MISS",
    "x-source-host": target.host,
  });

  const response = new Response(body, { status: 200, headers });
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET,HEAD,OPTIONS",
          "access-control-allow-headers": "content-type",
          "access-control-max-age": "86400",
        },
      });
    }

    if (url.pathname === "/health" || url.pathname === "/") {
      return json({
        status: "ok",
        service: "manga-api-image-proxy",
        allowed_hosts: Object.keys(REFERERS),
        edge_ttl_s: EDGE_TTL,
        max_bytes: MAX_BYTES,
      });
    }

    if (url.pathname !== "/img") {
      return json({ error: "not_found", message: "Use GET /img?url=..." }, 404);
    }

    const target = url.searchParams.get("url");
    if (!target) {
      return json({ error: "missing_url", message: "Pass ?url=<absolute image url>" }, 400);
    }

    return handleImage(target, request, ctx);
  },
};
