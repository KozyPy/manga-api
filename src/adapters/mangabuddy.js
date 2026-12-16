/**
 * MangaBuddy adapter.
 *
 * The site is Next.js; every page embeds a full `__NEXT_DATA__` payload, so we
 * read structured JSON instead of scraping markup. That makes it the most
 * stable source in the set.
 */
import { request } from "../http.js";
import { manga, chapter } from "../schema.js";
import { nextData, stripTags } from "../html.js";

const BASE = "https://mangabuddy.com";

function mapType(value) {
  const v = String(value?.name ?? value ?? "").toLowerCase();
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

function toManga(item) {
  return manga({
    source: "mangabuddy",
    sourceId: item.id ?? item.slug,
    slug: item.slug,
    title: item.name,
    altTitles: [
      ...(Array.isArray(item.altNames) ? item.altNames.map((a) => a?.name) : []),
      item.altName,
    ],
    description: stripTags(item.summary ?? ""),
    type: mapType(item.type),
    status: mapStatus(item.status),
    year: item.releaseDate ? Number(String(item.releaseDate).slice(0, 4)) : null,
    contentRating: item.contentRating ?? null,
    poster: { small: item.cover, medium: item.cover, large: item.cover },
    genres: Array.isArray(item.genres) ? item.genres.map((g) => g?.name ?? g) : [],
    themes: Array.isArray(item.themes) ? item.themes.map((g) => g?.name ?? g) : [],
    demographics: Array.isArray(item.demographics) ? item.demographics.map((g) => g?.name ?? g) : [],
    authors: Array.isArray(item.authors) ? item.authors.map((a) => ({ name: a?.name ?? a, role: "author" })) : [],
    rating: { score: item.rating ?? null, count: item.ratingsCount ?? null },
    follows: item.stats?.bookmarksCount ?? null,
    latestChapter: item.latestChapters?.[0]
      ? { number: Number((item.latestChapters[0].name ?? "").replace(/[^\d.]/g, "")), title: item.latestChapters[0].name, updatedAt: item.latestChapters[0].date }
      : {},
    url: `${BASE}${item.url ?? `/${item.slug}`}`,
    sources: ["mangabuddy"],
  });
}

function itemsFrom(payload) {
  const page = payload?.props?.pageProps ?? {};
  for (const key of ["ssrItems", "items", "mangas", "results"]) {
    if (Array.isArray(page[key])) return page[key];
  }
  if (page.initialManga) return [page.initialManga];
  return [];
}

export const mangabuddy = {
  id: "mangabuddy",
  label: "MangaBuddy",
  baseUrl: BASE,
  capabilities: { trending: true, search: true, detail: true, chapters: true, pages: true, genres: false },

  async search({ q, limit = 20 } = {}) {
    const html = await request(`${BASE}/search?q=${encodeURIComponent(q)}`, { referer: `${BASE}/` });
    const payload = nextData(html);
    if (!payload) return [];
    return itemsFrom(payload).slice(0, limit).map(toManga);
  },

  /** Latest updates double as a "recently updated" listing. */
  async trending({ limit = 30 } = {}) {
    const html = await request(`${BASE}/popular`, { referer: `${BASE}/` });
    const payload = nextData(html);
    if (!payload) return [];
    return itemsFrom(payload).slice(0, limit).map(toManga);
  },

  async getManga({ slug }) {
    const html = await request(`${BASE}${slug.startsWith("/") ? slug : `/${slug}`}`, { referer: `${BASE}/` });
    const payload = nextData(html);
    const item = payload?.props?.pageProps?.initialManga;
    if (!item) throw new Error(`mangabuddy: no manga payload for ${slug}`);
    return toManga(item);
  },

  async getChapters({ slug }) {
    const html = await request(`${BASE}${slug.startsWith("/") ? slug : `/${slug}`}`, { referer: `${BASE}/` });
    const payload = nextData(html);
    const item = payload?.props?.pageProps?.initialManga;
    const list = Array.isArray(item?.chapters) ? item.chapters : [];
    return list.map((c) => {
      const fromName = Number(String(c.name ?? "").replace(/[^\d.]/g, ""));
      return chapter({
        source: "mangabuddy",
        sourceId: c.id ?? c.slug,
        mangaId: `mangabuddy:${item.id ?? slug}`,
        number: Number.isFinite(fromName) && fromName > 0 ? fromName : Number.isFinite(Number(c.number)) ? Number(c.number) : null,
        title: c.name ?? null,
        publishedAt: c.date ?? c.updatedAt ?? null,
        url: `${BASE}${c.url ?? ""}`,
      });
    });
  },

  async getPages({ chapterPath }) {
    const path = chapterPath.startsWith("http") ? chapterPath : `${BASE}${chapterPath}`;
    const html = await request(path, { referer: `${BASE}/` });
    const payload = nextData(html);
    const page = payload?.props?.pageProps ?? {};

    const direct = page.initialChapter?.pages ?? page.initialChapter?.images ?? page.images ?? page.chapter?.images;
    if (Array.isArray(direct)) return direct.map((i) => (typeof i === "string" ? i : i?.url)).filter(Boolean);

    // Fallback: <img> tags that point at the image CDN.
    const out = [];
    const re = /<img[^>]+(?:data-src|src)="([^"]+)"/g;
    let m;
    while ((m = re.exec(html))) {
      if (/\.(webp|jpg|jpeg|png)/i.test(m[1]) && !/logo|icon|avatar|banner/i.test(m[1])) out.push(m[1]);
    }
    return [...new Set(out)];
  },
};
