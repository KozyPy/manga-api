/**
 * Kitsu adapter — JSON:API, metadata only.
 * Good synopsis/rating coverage and a stable numeric id.
 */
import { request } from "../http.js";
import { manga } from "../schema.js";

const BASE = "https://kitsu.io/api/edge";
const HEADERS = { accept: "application/vnd.api+json" };

function mapStatus(value) {
  const v = String(value ?? "").toLowerCase();
  if (v === "current") return "releasing";
  if (v === "finished") return "finished";
  if (v === "tba" || v === "unreleased") return "upcoming";
  return v || null;
}

function toManga(entry) {
  const a = entry.attributes ?? {};
  const titles = a.titles ?? {};
  return manga({
    source: "kitsu",
    sourceId: entry.id,
    slug: a.slug,
    title: a.canonicalTitle ?? titles.en ?? titles.en_jp,
    altTitles: Object.values(titles).filter(Boolean),
    description: a.synopsis ?? null,
    type: a.subtype ?? null,
    status: mapStatus(a.status),
    year: a.startDate ? Number(String(a.startDate).slice(0, 4)) : null,
    poster: {
      small: a.posterImage?.small,
      medium: a.posterImage?.medium,
      large: a.posterImage?.large ?? a.posterImage?.original,
    },
    rating: {
      score: a.averageRating ? Number(a.averageRating) / 10 : null,
      count: a.userCount ?? null,
    },
    links: { kitsu: `https://kitsu.io/manga/${a.slug}` },
    url: `https://kitsu.io/manga/${a.slug}`,
    sources: ["kitsu"],
  });
}

export const kitsu = {
  id: "kitsu",
  label: "Kitsu",
  baseUrl: "https://kitsu.io",
  capabilities: { trending: false, search: true, detail: true, chapters: false, pages: false, genres: false, metadataOnly: true },

  async search({ q, limit = 20 } = {}) {
    const json = await request(
      `${BASE}/manga?filter[text]=${encodeURIComponent(q)}&page[limit]=${Math.min(limit, 20)}`,
      { as: "json", headers: HEADERS },
    );
    return (json?.data ?? []).map(toManga);
  },

  async getManga({ id }) {
    const json = await request(`${BASE}/manga/${id}`, { as: "json", headers: HEADERS });
    if (!json?.data) throw new Error(`kitsu: no manga ${id}`);
    return toManga(json.data);
  },
};
