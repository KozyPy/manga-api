/**
 * AsuraComic (Asura Scans) adapter.
 *
 * Astro site: listing and detail data is serialized into `<astro-island>`
 * props. We decode that tagged encoding instead of parsing markup, and fall
 * back to regex over chapter links.
 */
import { request } from "../http.js";
import { manga, chapter } from "../schema.js";
import { astroIslands, stripTags, absoluteUrl } from "../html.js";

const BASE = "https://asuracomic.net";

function mapType(value) {
  const v = String(value ?? "").toLowerCase();
  if (v.includes("manhwa")) return "manhwa";
  if (v.includes("manhua")) return "manhua";
  if (v.includes("manga")) return "manga";
  return v || null;
}

function toManga(item) {
  const slug = item.slug ?? (item.comic_slug ?? null);
  const cover = item.cover_url ?? item.comic_cover ?? null;
  return manga({
    source: "asuracomic",
    sourceId: item.id ?? slug,
    slug,
    title: item.title ?? item.comic_name,
    description: stripTags(item.description ?? ""),
    type: mapType(item.type),
    status: item.status ? String(item.status).toLowerCase() : null,
    poster: { small: cover, medium: cover, large: cover },
    genres: Array.isArray(item.genres) ? item.genres.map((g) => g?.name ?? g) : [],
    rating: { score: item.rating ?? null, count: null },
    url: `${BASE}/series/${slug}`,
    sources: ["asuracomic"],
  });
}

function collectSeries(html) {
  const out = new Map();
  for (const island of astroIslands(html)) {
    const props = island.props ?? {};
    const candidates = [];
    if (Array.isArray(props.items)) candidates.push(...props.items);
    if (Array.isArray(props.chapters)) candidates.push(...props.chapters);
    if (Array.isArray(props.series)) candidates.push(...props.series);

    for (const item of candidates) {
      if (!item || typeof item !== "object") continue;
      if (item.comic_slug && item.comic_name) {
        const key = item.comic_slug;
        if (!out.has(key)) {
          out.set(key, {
            slug: key,
            title: item.comic_name,
            cover_url: item.comic_cover,
            type: item.type,
          });
        }
      } else if (item.slug && item.title) {
        if (!out.has(item.slug)) out.set(item.slug, item);
      }
    }
  }
  return [...out.values()];
}

export const asuracomic = {
  id: "asuracomic",
  label: "Asura Scans",
  baseUrl: BASE,
  capabilities: { trending: true, search: true, detail: true, chapters: true, pages: true, genres: false },

  async trending({ limit = 30 } = {}) {
    const html = await request(`${BASE}/series`, { referer: `${BASE}/` });
    return collectSeries(html).slice(0, limit).map(toManga);
  },

  async search({ q, limit = 20 } = {}) {
    const html = await request(`${BASE}/series?page=1&name=${encodeURIComponent(q)}`, { referer: `${BASE}/` });
    return collectSeries(html).slice(0, limit).map(toManga);
  },

  async getManga({ slug }) {
    const html = await request(`${BASE}/series/${slug}`, { referer: `${BASE}/` });
    const list = collectSeries(html);
    const match = list.find((s) => s.slug === slug) ?? list[0];
    if (!match) throw new Error(`asuracomic: no series payload for ${slug}`);
    return toManga(match);
  },

  async getChapters({ slug }) {
    const html = await request(`${BASE}/series/${slug}`, { referer: `${BASE}/` });
    const out = [];
    const seen = new Set();
    // Chapter links for this series look like `/comics/<slug>-<hash>/chapter/<n>`.
    // The page also embeds other series (latest updates, sidebar), so filter by slug.
    const re = /href="(\/comics\/([^"\/]+)\/chapter\/[^"]+)"/g;
    let m;
    while ((m = re.exec(html))) {
      const href = m[1];
      const comicSlug = m[2];
      if (comicSlug !== slug && !comicSlug.startsWith(`${slug}-`)) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const number = Number((href.match(/chapter\/([\d.]+)/) ?? [])[1]);
      out.push(
        chapter({
          source: "asuracomic",
          sourceId: href,
          mangaId: `asuracomic:${slug}`,
          number: Number.isFinite(number) ? number : null,
          title: Number.isFinite(number) ? `Chapter ${number}` : null,
          url: absoluteUrl(BASE, href),
        }),
      );
    }
    return out.sort((a, b) => (b.number ?? 0) - (a.number ?? 0));
  },

  async getPages({ chapterPath }) {
    const path = chapterPath.startsWith("http") ? chapterPath : `${BASE}${chapterPath}`;
    const html = await request(path, { referer: `${BASE}/` });

    const out = [];
    for (const island of astroIslands(html)) {
      const props = island.props ?? {};
      const images = props.images ?? props.pages ?? props.chapter?.images;
      if (Array.isArray(images)) {
        for (const img of images) {
          const url = typeof img === "string" ? img : img?.url ?? img?.src;
          if (url) out.push(url);
        }
      }
    }
    if (out.length) return [...new Set(out)];

    const re = /<img[^>]+(?:data-src|src)="(https:\/\/cdn\.[^"]+\.(?:webp|jpg|jpeg|png)[^"]*)"/g;
    let m;
    while ((m = re.exec(html))) out.push(m[1]);
    return [...new Set(out)];
  },
};
