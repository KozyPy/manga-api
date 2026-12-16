/**
 * AniList adapter — GraphQL, metadata only.
 * Used for enrichment and cross-source identity (`links.anilist`), not for
 * chapters or pages.
 */
import { manga } from "../schema.js";
import { stripTags } from "../html.js";

const ENDPOINT = "https://graphql.anilist.co";

const SEARCH_QUERY = `
query ($search: String, $page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    media(search: $search, type: MANGA, sort: POPULARITY_DESC) {
      id
      idMal
      title { romaji english native }
      description(asHtml: false)
      format
      status
      startDate { year }
      averageScore
      popularity
      favourites
      genres
      coverImage { medium large extraLarge }
      siteUrl
    }
  }
}`;

const BY_ID_QUERY = `
query ($id: Int) {
  Media(id: $id, type: MANGA) {
    id
    idMal
    title { romaji english native }
    description(asHtml: false)
    format
    status
    startDate { year }
    averageScore
    popularity
    favourites
    genres
    coverImage { medium large extraLarge }
    siteUrl
  }
}`;

function mapStatus(value) {
  const v = String(value ?? "").toLowerCase();
  if (v === "releasing") return "releasing";
  if (v === "finished") return "finished";
  if (v === "hiatus") return "on_hiatus";
  if (v === "cancelled") return "cancelled";
  return v || null;
}

function toManga(media) {
  return manga({
    source: "anilist",
    sourceId: media.id,
    slug: media.title?.romaji ? String(media.title.romaji).toLowerCase().replace(/[^a-z0-9]+/g, "-") : null,
    title: media.title?.english ?? media.title?.romaji ?? media.title?.native,
    altTitles: [media.title?.romaji, media.title?.native].filter(Boolean),
    description: stripTags(media.description ?? ""),
    type: String(media.format ?? "").toLowerCase() || null,
    status: mapStatus(media.status),
    year: media.startDate?.year ?? null,
    poster: {
      small: media.coverImage?.medium ?? media.coverImage?.small,
      medium: media.coverImage?.large ?? media.coverImage?.medium,
      large: media.coverImage?.extraLarge ?? media.coverImage?.large,
    },
    genres: media.genres ?? [],
    rating: { score: media.averageScore ? media.averageScore / 10 : null, count: media.popularity ?? null },
    follows: media.favourites ?? null,
    links: {
      anilist: media.siteUrl,
      mal: media.idMal ? `https://myanimelist.net/manga/${media.idMal}` : null,
    },
    url: media.siteUrl,
    sources: ["anilist"],
  });
}

async function gql(query, variables) {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`anilist ${res.status}`);
  const json = await res.json();
  if (json.errors) throw new Error(json.errors[0]?.message ?? "anilist error");
  return json.data;
}

export const anilist = {
  id: "anilist",
  label: "AniList",
  baseUrl: "https://anilist.co",
  capabilities: { trending: true, search: true, detail: true, chapters: false, pages: false, genres: false, metadataOnly: true },

  async search({ q, limit = 20, page = 1 } = {}) {
    const data = await gql(SEARCH_QUERY, { search: q, page, perPage: Math.min(limit, 50) });
    return (data?.Page?.media ?? []).map(toManga);
  },

  async getManga({ id }) {
    const data = await gql(BY_ID_QUERY, { id: Number(id) });
    if (!data?.Media) throw new Error(`anilist: no media ${id}`);
    return toManga(data.Media);
  },

  async trending({ limit = 30 } = {}) {
    const data = await gql(SEARCH_QUERY, { search: null, page: 1, perPage: Math.min(limit, 50) });
    return (data?.Page?.media ?? []).map(toManga);
  },
};
