# MangaShelf API

One clean, normalized JSON API over several public manga sources. Chapter and page data is scraped from reading sites; AniList and Kitsu add metadata, ratings, and cross-source identity.

```
GET /v1/trending?days=1&limit=30&excludeGenres=7,268929
GET /v1/search?q=solo+leveling&source=all
GET /v1/manga/mangapill/2
GET /v1/manga/mangapill/2/chapters
GET /v1/chapter/mangapill/%2Fchapters%2F2-11201000%2Fone-piece-chapter-1201
GET /v1/aggregate/trending?limit=30
```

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
| **MangaBuddy** | ✅ | ✅ | ✅ | ✅ | ✅ | Next.js `__NEXT_DATA__`, most stable |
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

---

## Deploy the image proxy (Cloudflare Worker)

You need a free Cloudflare account. **No credit card required** for Workers' free tier (100k requests/day).

### Option A — Dashboard (no CLI)

1. Go to <https://dash.cloudflare.com> → **Workers & Pages** → **Create** → **Worker**.
2. Name it `mangashelf-image-proxy` → **Deploy**.
3. Click **Edit code**, delete the sample, paste the entire contents of [`worker/src/index.js`](worker/src/index.js).
4. **Deploy** again.
5. Copy the URL shown, e.g. `https://mangashelf-image-proxy.your-name.workers.dev`.
6. Test it:

```bash
curl -I "https://mangashelf-image-proxy.your-name.workers.dev/health"
curl -o test.webp "https://mangashelf-image-proxy.your-name.workers.dev/img?url=https%3A%2F%2Fcdn.readdetectiveconan.com%2Ffile%2Fmangapill%2Fi%2F2.webp"
```

`test.webp` should be a real image, not HTML.

### Option B — Wrangler CLI

```bash
npm install -g wrangler
wrangler login                      # opens browser, authorises your account
cd worker
wrangler deploy                     # prints the workers.dev URL
```

`worker/wrangler.toml` already has the name and entry point. To use a custom domain, add a route in the dashboard under **Triggers → Custom Domains**.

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
IMAGE_PROXY_BASE=https://mangashelf-image-proxy.your-name.workers.dev
NODE_ENV=production
LOG_LEVEL=info
RATE_LIMIT_MAX=120
```

5. Deploy. Your API is at `https://<service>.onrender.com`.

> Free Render instances sleep after inactivity; the first request after idle takes ~30 s. The in-memory cache is cold on wake, which only affects latency.

### Deploy the API (Vercel)

Vercel runs serverless functions, so a long-lived Fastify server needs an adapter. Two workable options:

- **`vercel.json` + `api/index.js`** exporting the Fastify handler (already scaffolded), or
- keep the API on Render and use Vercel only for the frontend.

If you deploy the API to Vercel, remember each cold start has an empty cache, and function timeouts (10 s on Hobby) can be tight for a cold chapter scrape. Render or Fly.io is a better fit for this workload.

### Docker (self-host / Fly.io / Railway)

```bash
docker build -t mangashelf .
docker run -p 3000:3000 \
  -e IMAGE_PROXY_BASE=https://mangashelf-image-proxy.your-name.workers.dev \
  mangashelf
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
| `GET /v1/genres` | Genre/theme taxonomy (`source=mangafire`) |
| `GET /v1/manga/:source/:id` | Title detail |
| `GET /v1/manga/:source/:id/chapters` | Chapter list |
| `GET /v1/chapter/:source/:id` | Page image URLs (URL-encode the chapter path) |
| `GET /v1/aggregate/trending` | Merged trending across content sources |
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
