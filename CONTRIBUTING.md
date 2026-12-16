# Contributing

## Adding a source

An adapter is one file. It receives plain options and returns canonical records.

### 1. Create `src/adapters/yoursite.js`

```js
import { request } from "../http.js";
import { manga, chapter } from "../schema.js";

const BASE = "https://yoursite.com";

export const yoursite = {
  id: "yoursite",
  label: "Your Site",
  baseUrl: BASE,
  capabilities: {
    trending: true,
    search: true,
    detail: true,
    chapters: true,
    pages: true,
    genres: false,
    metadataOnly: false, // true for enrichment-only sources
  },

  async trending({ limit = 30 } = {}) {
    const html = await request(`${BASE}/popular`, { referer: `${BASE}/` });
    return []; // -> manga({...}) records
  },

  async search({ q, limit = 20 } = {}) {
    const html = await request(`${BASE}/search?q=${encodeURIComponent(q)}`, { referer: `${BASE}/` });
    return [];
  },

  async getManga({ id, slug }) {
    const html = await request(`${BASE}/manga/${slug}`, { referer: `${BASE}/` });
    return manga({ source: "yoursite", sourceId: id, slug, title: "..." });
  },

  async getChapters({ id, slug }) {
    const html = await request(`${BASE}/manga/${slug}`, { referer: `${BASE}/` });
    return []; // -> chapter({...}) records
  },

  async getPages({ chapterPath }) {
    const html = await request(chapterPath.startsWith("http") ? chapterPath : `${BASE}${chapterPath}`);
    return []; // array of absolute image URLs
  },
};
```

### 2. Register it in `src/registry.js`

```js
import { yoursite } from "./adapters/yoursite.js";

export const adapters = {
  // ...
  yoursite,
};
```

### 3. If the site's images need a Referer, allowlist the CDN

Add the host to **both**:

- `src/images.js` → `REFERERS`
- `worker/src/index.js` → `REFERERS`

Redeploy the worker after changing it.

### 4. Verify

```bash
npm run dev
curl "http://localhost:3000/v1/sources" | jq
curl "http://localhost:3000/v1/search?q=test&source=yoursite" | jq
curl "http://localhost:3000/v1/manga/yoursite/<id>" | jq
```

## Rules

- **Never** throw from `trending`/`search` for a recoverable condition; return `[]`. Throwing marks the source failed in `meta.perSource`, which is fine for genuine outages but noisy otherwise.
- Throw only when a capability is not implemented (`capabilities.<x> = false` and the router will refuse the route before calling you).
- Use `request()` from `src/http.js` — it handles rate limiting, retries, and the circuit breaker. Do not call `fetch` directly except for JSON APIs that need custom verbs (see `anilist.js`).
- Keep parsing defensive. Sites change markup; a missing selector should degrade to `null`, not crash.
- Do not add commentary about legality or ethics inside adapter code.

## Tests

```bash
npm test
```

Tests are fixture-based: save a real page to `test/fixtures/<source>/<page>.html` and assert the parser output. This keeps CI offline and fast.

## Style

- ES modules, no TypeScript build step.
- 2-space indent, double quotes, semicolons.
- No dependencies beyond what is in `package.json` without discussion.
