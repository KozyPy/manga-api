/**
 * MangaFire adapter.
 *
 * Public endpoints (no auth): /api/top-titles, /api/tags, /api/filter-options.
 * Detail/chapters/search sit behind a token the web app obtains at boot; those
 * methods report `capabilities.detail = false` when no token is configured and
 * the router falls back to sources that can serve them.
 */
import { request } from "../http.js";
import { manga, chapter, chapterRef } from "../schema.js";

const BASE = "https://mangafire.to";
const AJAX = {
  accept: "application/json, text/plain, */*",
  referer: `${BASE}/`,
};

/** genre ids used by the site's filter UI */
export const GENRES = {
  1: "Action", 2: "Adventure", 3: "Comedy", 4: "Boys Love", 5: "Crime",
  6: "Drama", 7: "Ecchi", 8: "Fantasy", 9: "Girls Love", 10: "Harem",
  11: "Historical", 12: "Horror", 13: "Isekai", 14: "Josei", 15: "Martial Arts",
  16: "Mecha", 17: "Military", 18: "Music", 19: "Mystery", 20: "Psychological",
  21: "Romance", 22: "School Life", 23: "Sci-Fi", 24: "Seinen", 25: "Shoujo",
  26: "Shounen", 27: "Slice of Life", 28: "Sports", 29: "Supernatural",
  30: "Thriller", 268929: "Adult", 268930: "Smut", 268932: "Mature",
};

function toManga(item) {
  return manga({
    source: "mangafire",
    sourceId: item.id,
    slug: item.slug,
    title: item.title,
    type: item.type,
    status: item.status,
    year: item.year,
    poster: {
      small: item.poster?.small,
      medium: item.poster?.medium,
      large: item.poster?.large,
    },
    latestChapter: {
      number: item.latestChapter,
      updatedAt: item.chapterUpdatedAt,
    },
    url: item.url ? `${BASE}${item.url}` : null,
    sources: ["mangafire"],
    rating: { score: null, count: null },
  });
}

export const mangafire = {
  id: "mangafire",
  label: "MangaFire",
  baseUrl: BASE,
  capabilities: { trending: true, search: false, detail: false, chapters: false, pages: false, genres: true },

  async trending({ days = 1, limit = 30, excludeGenres = [], includeGenres = [] } = {}) {
    const params = new URLSearchParams({ type: "trending", days: String(days), limit: String(limit) });
    for (const g of excludeGenres) params.append("genres_ex[]", String(g));
    for (const g of includeGenres) params.append("genres_in[]", String(g));

    const json = await request(`${BASE}/api/top-titles?${params}`, { as: "json", headers: AJAX });
    const items = Array.isArray(json?.items) ? json.items : [];
    return items.map((item) => ({ ...toManga(item), rank: item.rank ?? null }));
  },

  async genres() {
    const json = await request(`${BASE}/api/filter-options`, { as: "json", headers: AJAX });
    const data = json?.data ?? {};
    return {
      genres: (data.genres ?? []).map((g) => ({ id: g.id, name: g.name })),
      themes: (data.themes ?? []).map((g) => ({ id: g.id, name: g.name })),
      demographics: (data.demographics ?? []).map((g) => ({ id: g.id, name: g.name })),
      types: (data.types ?? []).map((g) => g.value ?? g.name),
      statuses: (data.statuses ?? []).map((g) => g.value ?? g.name),
      sorts: (data.sorts ?? []).map((g) => g.value ?? g.name),
    };
  },

  async search() {
    throw new Error("mangafire search requires a session token; use another source");
  },
  async getManga() {
    throw new Error("mangafire detail requires a session token; use another source");
  },
  async getChapters() {
    throw new Error("mangafire chapters requires a session token; use another source");
  },
  async getPages() {
    throw new Error("mangafire pages requires a session token; use another source");
  },
};

export { chapter, chapterRef };
