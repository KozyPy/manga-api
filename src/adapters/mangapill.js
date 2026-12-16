/**
 * MangaPill adapter — plain HTML, no JavaScript required.
 * Covers the full chain: search -> detail -> chapters -> page images.
 */
import { request } from "../http.js";
import { manga, chapter } from "../schema.js";
import { decodeEntities, stripTags, attr, absoluteUrl } from "../html.js";

const BASE = "https://mangapill.com";

function toManga({ id, slug, title, cover, description, type, status, year, genres }) {
  return manga({
    source: "mangapill",
    sourceId: id,
    slug,
    title,
    description,
    type,
    status,
    year,
    poster: { small: cover, medium: cover, large: cover },
    genres,
    url: `${BASE}/manga/${id}/${slug}`,
    sources: ["mangapill"],
  });
}

/** Search result cards: `<a href="/manga/{id}/{slug}">` + figure img + title div. */

/**
 * Card markup repeats the title ("One Piece One Piece") because the `alt`
 * attribute holds "title slug-title". Collapse an exact repeated half.
 */
function cleanTitle(raw) {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  const words = text.split(" ");
  if (words.length % 2 === 0) {
    const half = words.length / 2;
    const left = words.slice(0, half).join(" ");
    const right = words.slice(half).join(" ");
    if (left.toLowerCase() === right.toLowerCase()) return left;
  }
  return text;
}

function parseCards(html) {
  const out = [];
  const re = /<a[^>]+href="(\/manga\/(\d+)\/([^"]+))"[^>]*>([\s\S]{0,1200}?)<\/a>/g;
  let m;
  const seen = new Set();
  while ((m = re.exec(html))) {
    const [, href, id, slug, inner] = m;
    if (seen.has(id)) continue;
    seen.add(id);

    const imgTag = inner.match(/<img[^>]+>/)?.[0] ?? "";
    const cover = attr(imgTag, "data-src") ?? attr(imgTag, "src");
    const title = cleanTitle(
      stripTags(inner.match(/line-clamp-2[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "") ||
        decodeEntities(attr(imgTag, "alt") ?? ""),
    );

    out.push(toManga({ id, slug, title: title || slug.replace(/-/g, " "), cover }));
  }
  return out;
}

export const mangapill = {
  id: "mangapill",
  label: "MangaPill",
  baseUrl: BASE,
  capabilities: { trending: false, search: true, detail: true, chapters: true, pages: true, genres: false, latest: true },

  async search({ q, limit = 20 } = {}) {
    const html = await request(`${BASE}/search?q=${encodeURIComponent(q)}&type=&status=`, { referer: `${BASE}/` });
    return parseCards(html).slice(0, limit);
  },

  async getManga({ id, slug }) {
    const html = await request(`${BASE}/manga/${id}/${slug}`, { referer: `${BASE}/` });

    const title = stripTags(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? "") || slug;
    const description = stripTags(
      html.match(/<p class="text-sm text--secondary">([\s\S]*?)<\/p>/)?.[1] ?? "",
    );
    const cover = attr(html.match(/<img[^>]+(?:data-src|src)="[^"]*"[^>]*>/)?.[0] ?? "", "data-src")
      ?? attr(html.match(/<img[^>]+src="[^"]*"[^>]*>/)?.[0] ?? "", "src");

    // Detail page exposes a labelled meta grid: Type / Status / Year, then Genres chips.
    const field = (label) => {
      const re = new RegExp(`<label[^>]*>${label}</label>\\s*<div>([\\s\\S]*?)</div>`, "i");
      return stripTags(html.match(re)?.[1] ?? "") || null;
    };

    const genres = [...new Set(
      [...html.matchAll(/href="\/search\?genre=([^"]+)"/g)].map((m) => decodeEntities(decodeURIComponent(m[1]))),
    )];

    const rawType = field("Type");
    const type = rawType ? rawType.toLowerCase() : null;
    const statusMap = { publishing: "releasing", finished: "finished", hiatus: "on_hiatus" };
    const status = statusMap[(field("Status") ?? "").toLowerCase()] ?? field("Status");
    const yearRaw = field("Year");
    const year = yearRaw && /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : null;

    return toManga({ id, slug, title, description, cover, genres, type, status, year });
  },

  async getChapters({ id, slug }) {
    const html = await request(`${BASE}/manga/${id}/${slug}`, { referer: `${BASE}/` });
    const out = [];
    const re = /<a[^>]+href="(\/chapters\/[^"]+)"[^>]*>([\s\S]{0,200}?)<\/a>/g;
    let m;
    const seen = new Set();
    while ((m = re.exec(html))) {
      const [, href, inner] = m;
      if (seen.has(href)) continue;
      seen.add(href);
      const title = stripTags(inner);
      const number = Number((title.match(/([\d.]+)/) ?? [])[1]);
      out.push(
        chapter({
          source: "mangapill",
          sourceId: href,
          mangaId: `mangapill:${id}`,
          number: Number.isFinite(number) ? number : null,
          title,
          url: absoluteUrl(BASE, href),
        }),
      );
    }
    return out;
  },

  async getPages({ chapterPath }) {
    const path = chapterPath.startsWith("http") ? chapterPath : `${BASE}${chapterPath}`;
    const html = await request(path, { referer: `${BASE}/` });
    const pages = [];
    const re = /<img[^>]+class="js-page"[^>]*>/g;
    let m;
    while ((m = re.exec(html))) {
      const src = attr(m[0], "data-src") ?? attr(m[0], "src");
      if (src) pages.push(src);
    }
    return pages;
  },

  /**
   * Recently released chapters across the whole site. The page renders 120
   * cards; each carries the chapter link, a chapter number badge and the
   * parent manga link, which is enough to build a reader home feed.
   */
  async latest({ limit = 60 } = {}) {
    const html = await request(`${BASE}/chapters`, { referer: `${BASE}/` });
    const out = [];
    const seen = new Set();

    // Each card is a chapter anchor (thumbnail) followed by the chapter number
    // anchor and the manga anchor. Match a window and pull all three links.
    const cardRe =
      /<a href="(\/chapters\/[^"]+)"[^>]*>([\s\S]{0,500}?)<\/a>[\s\S]{0,200}?<a href="\/chapters\/[^"]+"[^>]*>[\s\S]{0,120}?<div[^>]*>#([\d.]+)<\/div>[\s\S]{0,80}?<a href="(\/manga\/(\d+)\/([^"]+))"[^>]*>([\s\S]{0,300}?)<\/a>/g;
    let m;
    while ((m = cardRe.exec(html)) && out.length < limit) {
      const [, chapterHref, inner, numberRaw, mangaHref, mangaId, slug, titleBlock] = m;
      if (seen.has(chapterHref)) continue;
      seen.add(chapterHref);

      const img = inner.match(/<img[^>]+>/)?.[0] ?? "";
      const cover = attr(img, "data-src") ?? attr(img, "src");
      const title =
        stripTags(titleBlock.match(/line-clamp-2[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "") ||
        cleanTitle(decodeEntities(attr(img, "alt") ?? "")).replace(/\s+Chapter\s+[\d.]+$/i, "");
      const number = Number(numberRaw);

      out.push({
        manga: toManga({ id: mangaId, slug, title, cover }),
        chapter: chapter({
          source: "mangapill",
          sourceId: chapterHref,
          mangaId: `mangapill:${mangaId}`,
          number: Number.isFinite(number) ? number : null,
          title: Number.isFinite(number) ? `Chapter ${number}` : null,
          url: absoluteUrl(BASE, chapterHref),
        }),
      });
    }

    return out;
  },
};
