# Manga API — Unified Manga REST API

[![CI](https://github.com/KozyPy/manga-api/actions/workflows/ci.yml/badge.svg)](https://github.com/KozyPy/manga-api/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](package.json)
[![Fastify](https://img.shields.io/badge/fastify-v5-black)](https://fastify.dev)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-blue.svg)](CONTRIBUTING.md)
[![Stars](https://img.shields.io/github/stars/KozyPy/manga-api?style=social)](https://github.com/KozyPy/manga-api/stargazers)

> **One clean, normalized JSON API over 6 manga sources.** Search, trending, title detail, chapter lists and page images — all behind a single schema. Chapter/page data is scraped from reading sites; AniList and Kitsu add metadata, ratings and cross-source identity.

**Keywords:** manga API · manga scraper · manga REST API · manhwa · manhua · MangaFire · MangaPill · MangaBuddy · Asura Scans · AniList · Kitsu · Node.js · Fastify · Cloudflare Worker

```bash
# Try it locally in 30 seconds
git clone https://github.com/KozyPy/manga-api.git
cd manga-api && npm install && npm start
# → http://localhost:3000  ·  docs at /docs
```

```bash
curl "http://localhost:3000/v1/search?q=solo+leveling&source=all"
curl "http://localhost:3000/v1/trending?limit=10&excludeGenres=7,268929"
curl "http://localhost:3000/v1/manga/mangapill/2"
curl "http://localhost:3000/v1/manga/mangapill/2/chapters"
```

```
GET /v1/trending?days=1&limit=30&excludeGenres=7,268929
GET /v1/search?q=solo+leveling&source=all
GET /v1/manga/mangapill/2
GET /v1/manga/mangapill/2/chapters
GET /v1/chapter/mangapill/%2Fchapters%2F2-11201000%2Fone-piece-chapter-1201
GET /v1/aggregate/trending?limit=30
```

## Features

- **6 sources, 1 schema** — MangaFire, MangaPill, MangaBuddy, Asura Scans (content) + AniList, Kitsu (metadata).
- **Catalog browse** — paginated, filterable AniList catalog (`/v1/browse`) for building a real front-end.
- **Title → source resolver** — `/v1/resolve` matches a catalog title onto the reading sites that actually carry it.
- **Cross-source dedupe** — same title from 3 sites collapses into one record with `sources[]` and `variants[]`.
- **Full chain** — search → detail → chapters → page images.
- **Image proxy on Cloudflare Workers** — adds the `Referer` that source CDNs demand; zero bandwidth cost on Render/Vercel.
- **Built to degrade** — per-host rate limits, retries with backoff, circuit breaker, TTL cache with single-flight.
- **OpenAPI docs** — Swagger UI at `/docs`, typed schemas for every route.
- **Deploy anywhere** — Render, Vercel, Docker, Fly.io. MIT licensed.

## Contents

- [Sources](#sources)
- [Why a separate image proxy](#why-a-separate-image-proxy)
- [Deploy the image proxy (Cloudflare Worker)](#deploy-the-image-proxy-cloudflare-worker)
- [Deploy the API (Render)](#deploy-the-api-render)
- [Deploy the API (Vercel)](#deploy-the-api-vercel)
- [Docker](#docker-self-host--flyio--railway)
- [Local development](#local-development)
- [API reference](#api-reference)
- [Operational notes](#operational-notes)
- [Contributing](#contributing)

Every response uses the same envelope:

```json
{
  "data": [ ... ],
  "meta": { "source": "mangapill", "cached": false, "took_ms": 412, "error": null }
}
```

## Sources

| Source | Trending | Search | Detail | Chapters | Pages | Notes |
|---|---|---|---|---|---|---|
| **MangaFire** | ✅ | – | – | – | – | Public JSON; detail needs a session token |
| **MangaPill** | – | ✅ | ✅ | ✅ | ✅ | HTML; CDN needs `Referer` |
| **MangaBuddy** | ✅ | ✅ | ✅ | ✅ | ✅ | JSON API at `api.comizy.io` (full chapter list) |
| **Asura Scans** | ✅ | ✅ | ✅ | ✅ | ✅ | Astro island props |
| **AniList** | ✅ | ✅ | ✅ | – | – | GraphQL, metadata only |
| **Kitsu** | – | ✅ | ✅ | – | – | JSON:API, metadata only |

Adapters live in `src/adapters/`. Adding a source means writing one file and registering it in `src/registry.js` — see [CONTRIBUTING.md](CONTRIBUTING.md).

## Why a separate image proxy

Source CDNs (MangaPill especially) reject hotlinked images with **403 "you have been blocked"** unless the request carries the source site's `Referer`. A browser cannot send that for a third-party `<img>`, and serving the bytes from the API would burn the egress allowance of Render/Vercel.

So images are served by a **Cloudflare Worker** (`worker/`), which:

- adds the correct `Referer` per host,
- caches each image at the edge for 30 days,
- costs nothing at the volumes a hobby project generates.

The API only rewrites image URLs to the worker. It never touches image bytes.

```
API response poster URL
  -> https://<worker>.workers.dev/img?url=<encoded upstream url>
  -> worker fetches with Referer, caches, returns bytes
```

Set `IMAGE_PROXY_BASE` to your worker URL. Without it, raw upstream URLs are returned (and MangaPill covers will 403 in a browser).

## Image proxy modes

The API picks a mode automatically, so local development needs no setup:

| Mode | When | Behaviour |
|---|---|---|
| **local** | no `IMAGE_PROXY_BASE`, `NODE_ENV` not `production` | API serves images itself at `GET /v1/image` (with the right `Referer`, 24 h cache) |
| **worker** | `IMAGE_PROXY_BASE` is set | URLs rewritten to your Cloudflare Worker; API never touches image bytes |
| **off** | `IMAGE_PROXY=false`, or production with no worker | raw upstream URLs returned |

```bash
# Local: nothing to configure, images just work
npm start
curl http://localhost:3000/health          # -> "image_proxy": { "mode": "local" }

# Production: point at your worker
IMAGE_PROXY_BASE=https://manga-api-image-proxy.you.workers.dev NODE_ENV=production npm start
# -> "image_proxy": { "mode": "worker", "worker_configured": true }
```

`/v1/image` returns `404` outside local mode on purpose — in production image bytes must come from Cloudflare, not from your Render/Vercel egress.

---

## Deploy the image proxy (Cloudflare Worker)

You need a free Cloudflare account. **No credit card required** for Workers' free tier (100k requests/day). Pick either path — both deploy the same [`worker/src/index.js`](worker/src/index.js).

### Option A — Dashboard (no CLI, ~2 minutes)

1. Go to <https://dash.cloudflare.com> → **Workers & Pages** → **Create** → **Worker**.
2. Name it `manga-api-image-proxy` → **Deploy**.
3. Click **Edit code**, delete the sample, paste the entire contents of [`worker/src/index.js`](worker/src/index.js).
4. **Deploy** again.
5. Copy the URL shown, e.g. `https://manga-api-image-proxy.your-name.workers.dev`.
6. Test it:

```bash
curl -I "https://manga-api-image-proxy.your-name.workers.dev/health"
curl -o test.webp "https://manga-api-image-proxy.your-name.workers.dev/img?url=https%3A%2F%2Fcdn.readdetectiveconan.com%2Ffile%2Fmangapill%2Fi%2F2.webp"
```

`test.webp` should be a real image, not HTML. Then set `IMAGE_PROXY_BASE` on your API host to that URL.

### Option B — Wrangler CLI

```bash
npm install -g wrangler
wrangler login                      # opens browser, authorises your account
cd worker
wrangler deploy                     # prints the workers.dev URL
```

`worker/wrangler.toml` already has the name and entry point. To use a custom domain, add a route in the dashboard under **Triggers → Custom Domains**.

> **Note:** `wrangler` needs the `workerd` native binary, which is not available on Termux/Android or some restricted sandboxes. If `wrangler deploy` fails with a `workerd` error, use Option A.

### Verify the worker

```bash
BASE=https://manga-api-image-proxy.your-name.workers.dev
curl -s "$BASE/health"                     # JSON with allowed_hosts
curl -sI "$BASE/img?url=https%3A%2F%2Fcdn.asurascans.com%2Fasura-images%2Fcovers%2Ftest.webp" | head -3
# expect: HTTP/2 200, content-type: image/webp, x-cache: MISS then HIT on repeat
```

### Optional hardening

Add these in **Settings → Variables** if you want to lock the proxy down:

| Variable | Purpose |
|---|---|
| `ALLOWED_ORIGINS` | Comma-separated origins allowed to embed images |

The worker already allowlists upstream image hosts in its `REFERERS` map. Anything else returns `403 host_not_allowed`. Add new hosts there when you add a source.

---

## Deploy the API (Render)

1. Push this repo to GitHub.
2. Render → **New → Web Service** → connect the repo.
3. Settings:
   - **Runtime**: Node
   - **Build command**: `npm ci`
   - **Start command**: `npm start`
   - **Health check path**: `/health`
4. Environment:

```
NODE_ENV=production
IMAGE_PROXY_BASE=https://manga-api-image-proxy.your-name.workers.dev
LOG_LEVEL=info
RATE_LIMIT_MAX=120
```

5. Deploy. Your API is at `https://<service>.onrender.com`.
6. Confirm the mode: `curl https://<service>.onrender.com/health` → `"image_proxy": { "mode": "worker", "worker_configured": true }`.

> `NODE_ENV=production` without `IMAGE_PROXY_BASE` falls back to mode `off`: the API works, but MangaPill covers will 403 in a browser. Deploy the worker first, then set the variable.

> Free Render instances sleep after inactivity; the first request after idle takes ~30 s. The in-memory cache is cold on wake, which only affects latency.

### Deploy the API (Vercel)

Vercel runs serverless functions, so a long-lived Fastify server needs an adapter. Two workable options:

- **`vercel.json` + `api/index.js`** exporting the Fastify handler (already scaffolded), or
- keep the API on Render and use Vercel only for the frontend.

If you deploy the API to Vercel, remember each cold start has an empty cache, and function timeouts (10 s on Hobby) can be tight for a cold chapter scrape. Render or Fly.io is a better fit for this workload.

### Docker (self-host / Fly.io / Railway)

```bash
docker build -t manga-api .
docker run -p 3000:3000 \
  -e IMAGE_PROXY_BASE=https://manga-api-image-proxy.your-name.workers.dev \
  manga-api
```

---

## Local development

```bash
npm install
IMAGE_PROXY_BASE=https://your-worker.workers.dev npm run dev
# API      http://localhost:3000
# Docs     http://localhost:3000/docs
```

Without `IMAGE_PROXY_BASE`, the API returns raw CDN URLs. Scraping still works; only browser image loading is affected.

## API reference

Interactive OpenAPI docs are served at **`/docs`** when the server runs.

| Endpoint | Description |
|---|---|
| `GET /health` | Liveness, cache stats, upstream circuit-breaker state |
| `GET /v1/sources` | Adapters and their capabilities |
| `GET /v1/trending` | `source`, `days`, `limit`, `excludeGenres`, `includeGenres` |
| `GET /v1/search` | `q`, `source` (`all` merges + dedupes), `limit` |
| `GET /v1/genres` | Genre/theme taxonomy (`source=anilist` for the web client) |
| `GET /v1/browse` | Paginated catalog: `page`, `perPage`, `type`, `genres`, `status`, `sort`, `search`, `year` |
| `GET /v1/latest` | Recently released chapters across content sources |
| `GET /v1/resolve/:source/:id` | Catalog title → `readable[]` sources that can serve chapters |
| `GET /v1/manga/:source/:id` | Title detail |
| `GET /v1/manga/:source/:id/chapters` | Chapter list |
| `GET /v1/chapter/:source/:id` | Page image URLs (URL-encode the chapter path) |
| `GET /v1/aggregate/trending` | Merged trending across content sources |
| `GET /v1/image` | Local-only image proxy (`mode=local`); `404` in production |
| `GET /v1/image-hosts` | Probe every image CDN and report reachability (`?force=true` bypasses the 10 min cache) |
| `GET /v1/raw/mangafire/*` | Raw MangaFire public API passthrough |

### Canonical schema

```ts
Manga {
  id, source, sourceId, slug, title, normalizedTitle, altTitles[],
  description, type, status, year, contentRating,
  poster { small, medium, large },
  genres[], themes[], demographics[],
  authors[{ name, role }],
  rating { score, count }, follows,
  links { anilist, mal, kitsu, ... },
  latestChapter { number, title, updatedAt },
  url, sources[], variants[{ source, sourceId, url }]
}

Chapter {
  id, source, sourceId, mangaId, number, title, volume,
  language, pages[], publishedAt, url
}
```

`variants` appears on merged records and lists every source that contributed.

## Operational notes

- **Caching** — in-memory TTL cache with single-flight de-duplication. Trending 10 min, search 5 min, detail 6 h, chapters 30 min, pages 1 h.
- **Rate limiting** — per-host token bucket (3 req/s, burst 6) plus a 120 req/min limit per client on the public API.
- **Circuit breaker** — 5 consecutive upstream failures open the breaker for 60 s, so a dead source degrades instead of hanging requests.
- **Error envelope** — errors always come back as `{ data: null, meta: { error: { code, message } } }`.

## Legal

This project only reads publicly accessible pages and APIs. It does not host or mirror content. Respect each source's terms of service and local copyright law; use it for personal, non-commercial purposes.

## License

MIT — see [LICENSE](LICENSE).
