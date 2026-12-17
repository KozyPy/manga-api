/**
 * MangaBuddy adapter.
 *
 * MangaBuddy moved from a Next.js site with embedded `__NEXT_DATA__` to a
 * proper JSON API at api.comizy.io (the front-end at comizy.io calls it).
 * Using the API directly means:
 *   - the full chapter list (the server-rendered page only inlined ~50),
 *   - chapter images by chapter id (no HTML scraping),
 *   - stable JSON shapes instead of fragile regexes.
 *
 * The public site URLs still live on mangabuddy.com / comizy.io, so links,
 * slugs and Referers are unchanged.
 */
import { request } from "../http.js";
import { manga, chapter } from "../schema.js";
import { stripTags } from "../html.js";

const BASE = "https://mangabuddy.com";
const API = "https://api.comizy.io";

function mapType(value) {
  const v = String(value?.name ?? value?.slug ?? value ?? "").toLowerCase();
  if (v.includes("manhwa")) return "manhwa";
  if (v.includes("manhua")) return "manhua";
  if (v.includes("manga")) return "manga";
  return v || null;
}

function mapStatus(value) {
  const v = String(value ?? "").toLowerCase();
  if (v.includes("ongoing")) return "releasing";
  if (v.includes("completed")) return "finished";
  if (v.includes("hiatus")) return "on_hiatus";
  return v || null;
}

/** Parse a chapter number from "Chapter 202", "Chapter 0.1", "Vol. 2 Chapter 132". */
function numberOf(ch) {
  if (Number.isFinite(Number(ch?.number)) && Number(ch.number) > 0) return Number(ch.number);
  const fromName = String(ch?.name ?? "").replace(/[^\d.]/g, "");
  const n = Number(fromName);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function toManga(item) {
  return manga({
    source: "mangabuddy",
    sourceId: item.id ?? item.slug,
    slug: item.slug ?? (item.url ? String(item.url).replace(/^\//, "") : null),
    title: item.name ?? item.title,
    altTitles: [
      ...(Array.isArray(item.alt_names) ? item.alt_names.map((a) => a?.name) : []),
      ...(Array.isArray(item.altNames) ? item.altNames.map((a) => a?.name) : []),
      item.alt_name,
      item.altName,
    ].filter(Boolean),
    description: stripTags(item.summary ?? ""),
    type: mapType(item.type),
    status: mapStatus(item.status),
    year: item.release_date || item.releaseDate ? Number(String(item.release_date ?? item.releaseDate).slice(0, 4)) : null,
    contentRating: item.content_rating ?? item.contentRating ?? null,
    poster: { small: item.cover, medium: item.cover, large: item.cover },
    genres: Array.isArray(item.genres) ? item.genres.map((g) => g?.name ?? g) : [],
    themes: Array.isArray(item.themes) ? item.themes.map((g) => g?.name ?? g) : [],
    demographics: Array.isArray(item.demographics) ? item.demographics.map((g) => g?.name ?? g) : [],
    authors: Array.isArray(item.authors) ? item.authors.map((a) => ({ name: a?.name ?? a, role: "author" })) : [],
    // The API's rating is out of 5; the shared schema is out of 10.
    rating: { score: item.rating != null ? Number(item.rating) * 2 : null, count: item.ratings_count ?? item.ratingsCount ?? null },
    follows: item.stats?.bookmarks_count ?? item.stats?.bookmarksCount ?? null,
    latestChapter: item.latest_chapters?.[0]
      ? {
          number: numberOf(item.latest_chapters[0]),
          title: item.latest_chapters[0].name,
          updatedAt: item.latest_chapters[0].updated_at ?? item.latest_chapters[0].date,
        }
      : {},
    url: `${BASE}${item.url ?? `/${item.slug}`}`,
    sources: ["mangabuddy"],
  });
}

/** GET an API path and return `data`, turning the API's own error envelope into an Error. */
async function apiGet(path) {
  const body = await request(`${API}${path}`, {
    referer: "https://comizy.io/",
    headers: { accept: "application/json" },
  });
  let json;
  try {
    json = typeof body === "string" ? JSON.parse(body) : body;
  } catch {
    throw new Error("mangabuddy: API returned non-JSON");
  }
  if (json?.success === false || !json?.data) {
    const err = new Error(json?.message ?? `mangabuddy: API error for ${path}`);
    err.statusCode = json?.code === "NOT_FOUND" ? 404 : 502;
    throw err;
  }
  return json.data;
}

/** Items may come back as an array or wrapped under `items`. */
function itemsOf(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.results)) return data.results;
  return [];
}

export const mangabuddy = {
  id: "mangabuddy",
  label: "MangaBuddy",
  baseUrl: BASE,
  capabilities: { trending: true, search: true, detail: true, chapters: true, pages: true, genres: false },

  async search({ q, limit = 20 } = {}) {
    const data = await apiGet(`/titles/search?q=${encodeURIComponent(q)}`);
    return itemsOf(data).slice(0, limit).map(toManga);
  },

  /** Popular listing doubles as a "trending" feed. */
  async trending({ limit = 30 } = {}) {
    const html = await request(`${BASE}/popular`, { referer: `${BASE}/` }).catch(() => "");
    const payload = nextDataSafe(html);
    const items = itemsFrom(payload);
    if (items.length) return items.slice(0, limit).map(toManga);

    // Fallback: the API search with an empty query returns a browse list.
    const data = await apiGet(`/titles/search?q=`);
    return itemsOf(data).slice(0, limit).map(toManga);
  },

  async getManga({ slug, id }) {
    // Detail routes carry the source id (an opaque alphanumeric token, e.g.
    // "njZEE65q") while browse/chapter links may carry the slug. Try the id
    // endpoint first; slugs such as "solo-leveling" contain a hyphen and skip
    // straight to the search fallback.
    const clean = String(slug ?? id ?? "").replace(/^\/+/, "");
    const candidateId = id != null ? String(id) : "";

    if (/^[A-Za-z0-9]+$/.test(candidateId)) {
      try {
        const data = await apiGet(`/titles/${encodeURIComponent(candidateId)}`);
        return toManga(data.title ?? data);
      } catch {
        /* not an id — fall through to a slug search */
      }
    }

    const data = await apiGet(`/titles/search?q=${encodeURIComponent(clean.replace(/-/g, " "))}`);
    const items = itemsOf(data);
    const exact = items.find((it) => it.slug === clean || it.url === `/${clean}`);
    const pick = exact ?? items[0];
    if (!pick) {
      const err = new Error(`mangabuddy: no title for ${clean || id}`);
      err.statusCode = 404;
      throw err;
    }
    return toManga(pick);
  },

  async getChapters({ slug, id }) {
    const record = await mangabuddy.getManga({ slug, id });
    const titleId = String(record.sourceId);
    const data = await apiGet(`/titles/${encodeURIComponent(titleId)}/chapters`);
    const list = Array.isArray(data?.chapters) ? data.chapters : itemsOf(data);
    return list
      .map((c) =>
        chapter({
          source: "mangabuddy",
          sourceId: c.id,
          mangaId: `mangabuddy:${titleId}`,
          number: numberOf(c),
          title: c.name ?? null,
          publishedAt: c.updated_at ?? c.date ?? c.updatedAt ?? null,
          url: `${BASE}${c.url ?? ""}`,
        }),
      )
      .sort((a, b) => (b.number ?? 0) - (a.number ?? 0));
  },

  async getPages({ chapterPath }) {
    // Expected shape: /<slug>/chapter-<n>.
    //
    // The JSON API's /images endpoint only returns the first few pages of a
    // chapter, while the server-rendered chapter page embeds the complete page
    // list in __NEXT_DATA__. So read the HTML first and fall back to the API.
    const clean = String(chapterPath ?? "").replace(/^https?:\/\/[^/]+/, "").replace(/^\/+/, "").split("?")[0];

    try {
      const html = await request(`${BASE}/${clean}`, { referer: `${BASE}/` });
      const payload = nextDataSafe(html);
      const pages = payload?.props?.pageProps?.initialChapter?.pages;
      if (Array.isArray(pages) && pages.length) {
        return pages.map((p) => (typeof p === "string" ? p : p?.url ?? p?.src)).filter(Boolean);
      }
    } catch {
      /* fall through to the API */
    }

    // API fallback: resolve the chapter slug to its id, then ask for images.
    const slug = clean.split("/")[0];
    const chapterSlug = clean.split("/")[1] ?? "";

    const record = await mangabuddy.getManga({ slug });
    const titleId = String(record.sourceId);
    const data = await apiGet(`/titles/${encodeURIComponent(titleId)}/chapters`);
    const list = Array.isArray(data?.chapters) ? data.chapters : itemsOf(data);

    const match =
      list.find((c) => c.slug === chapterSlug) ??
      list.find((c) => String(c.url ?? "").endsWith(`/${chapterSlug}`)) ??
      list.find((c) => c.id === chapterSlug);

    if (match?.id) {
      const imgData = await apiGet(`/titles/${encodeURIComponent(titleId)}/chapters/${encodeURIComponent(match.id)}/images`);
      const images = Array.isArray(imgData?.images) ? imgData.images : [];
      if (images.length) return images;
    }

    return [];
  },
};

/** Local copies of the Next.js helpers, only used for the HTML fallbacks above. */
function nextDataSafe(html) {
  const raw = String(html ?? "").match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function itemsFrom(payload) {
  const page = payload?.props?.pageProps ?? {};
  for (const key of ["ssrItems", "items", "mangas", "results"]) {
    if (Array.isArray(page[key])) return page[key];
  }
  if (page.initialManga) return [page.initialManga];
  return [];
}
