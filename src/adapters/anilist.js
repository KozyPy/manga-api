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
    pageInfo { total currentPage lastPage hasNextPage }
    media(search: $search, type: MANGA, sort: POPULARITY_DESC) {
      id
      idMal
      title { romaji english native }
      description(asHtml: false)
      format
      status
      chapters
      volumes
      startDate { year }
      averageScore
      popularity
      favourites
      genres
      tags { name isMediaSpoiler }
      countryOfOrigin
      coverImage { medium large extraLarge color }
      bannerImage
      siteUrl
    }
  }
}`;

/**
 * Catalog browse. AniList's `Page` query supports the same filters a reader
 * site's advanced search needs: format, country, status, genre, year, sort.
 *
 * Note: AniList has no MANHWA/MANHUA *format* — Korean webtoons are
 * `format: MANGA` with `countryOfOrigin: KR`, Chinese ones `CN`/`TW`. So the
 * `type` filter maps onto country here, which is what readers actually mean.
 */
const BROWSE_QUERY = `
query ($page: Int, $perPage: Int, $genreIn: [String], $country: CountryCode, $status: MediaStatus, $sort: [MediaSort], $search: String, $seasonYear: Int) {
  Page(page: $page, perPage: $perPage) {
    pageInfo { total currentPage lastPage hasNextPage perPage }
    media(
      type: MANGA
      genre_in: $genreIn
      countryOfOrigin: $country
      status: $status
      sort: $sort
      search: $search
      seasonYear: $seasonYear
      isAdult: false
    ) {
      id
      idMal
      title { romaji english native }
      description(asHtml: false)
      format
      status
      chapters
      volumes
      startDate { year month day }
      averageScore
      popularity
      favourites
      genres
      tags { name isMediaSpoiler }
      countryOfOrigin
      coverImage { medium large extraLarge color }
      bannerImage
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
    chapters
    volumes
    startDate { year month day }
    endDate { year month day }
    averageScore
    popularity
    favourites
    genres
    tags { name isMediaSpoiler }
    countryOfOrigin
    coverImage { medium large extraLarge color }
    bannerImage
    siteUrl
    staff(perPage: 6) { edges { role node { name { full } } } }
    relations { edges { relationType node { id type title { romaji english } coverImage { large } siteUrl } } }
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
    type: typeFrom(media),
    status: mapStatus(media.status),
    year: media.startDate?.year ?? null,
    poster: {
      small: media.coverImage?.medium ?? media.coverImage?.small,
      medium: media.coverImage?.large ?? media.coverImage?.medium,
      large: media.coverImage?.extraLarge ?? media.coverImage?.large,
    },
    genres: media.genres ?? [],
    themes: (media.tags ?? []).filter((t) => !t?.isMediaSpoiler).map((t) => t?.name).filter(Boolean),
    authors: (media.staff?.edges ?? []).map((e) => ({ name: e?.node?.name?.full, role: e?.role })),
    rating: { score: media.averageScore ? media.averageScore / 10 : null, count: media.popularity ?? null },
    follows: media.favourites ?? null,
    links: {
      anilist: media.siteUrl,
      mal: media.idMal ? `https://myanimelist.net/manga/${media.idMal}` : null,
    },
    url: media.siteUrl,
    sources: ["anilist"],
    // Extra fields the web client uses; not part of the base schema but harmless
    // for API consumers and needed for banners, chapter counts and relations.
    banner: media.bannerImage ?? null,
    accentColor: media.coverImage?.color ?? null,
    totalChapters: media.chapters ?? null,
    totalVolumes: media.volumes ?? null,
    country: media.countryOfOrigin ?? null,
    format: media.format ?? null,
    relations: (media.relations?.edges ?? [])
      .filter((e) => e?.node?.type === "MANGA")
      .map((e) => ({
        relation: e.relationType,
        id: e.node.id,
        title: e.node.title?.english ?? e.node.title?.romaji,
        poster: e.node.coverImage?.large ?? null,
        url: e.node.siteUrl,
      }))
      .slice(0, 12),
  });
}

/**
 * Readers think in "manhwa / manhua / manga". AniList models that as country
 * plus format, so collapse the two into the vocabulary the UI uses.
 */
function typeFrom(media) {
  const fmt = String(media.format ?? "").toUpperCase();
  const country = String(media.countryOfOrigin ?? "").toUpperCase();
  if (fmt === "ONE_SHOT") return "one_shot";
  if (country === "KR") return "manhwa";
  if (country === "CN" || country === "TW" || country === "HK") return "manhua";
  if (country === "JP") return "manga";
  return fmt ? fmt.toLowerCase() : null;
}

const COUNTRY_FOR_TYPE = {
  manhwa: "KR",
  manhua: "CN",
  manga: "JP",
};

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
  capabilities: {
    trending: true,
    search: true,
    detail: true,
    chapters: false,
    pages: false,
    genres: true,
    browse: true,
    latest: false,
    metadataOnly: true,
  },

  /** Static taxonomy the web client needs to build filter controls. */
  async genres() {
    const data = await gql(`query { GenreCollection }`, {});
    return {
      genres: (data?.GenreCollection ?? []).map((name) => ({ id: name, name })),
      themes: [],
      demographics: [],
      types: [
        { id: "manhwa", name: "Manhwa", country: "KR" },
        { id: "manhua", name: "Manhua", country: "CN" },
        { id: "manga", name: "Manga", country: "JP" },
        { id: "one_shot", name: "One-shot", country: null },
      ],
      statuses: [
        { id: "releasing", name: "Releasing" },
        { id: "finished", name: "Finished" },
        { id: "on_hiatus", name: "Hiatus" },
        { id: "not_yet_released", name: "Not yet released" },
        { id: "cancelled", name: "Cancelled" },
      ],
      sorts: [
        { id: "popularity", name: "Most popular" },
        { id: "trending", name: "Trending now" },
        { id: "score", name: "Highest rated" },
        { id: "favourites", name: "Most favourited" },
        { id: "newest", name: "Newest" },
        { id: "title", name: "Title A-Z" },
      ],
    };
  },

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

  /**
   * Paginated catalog browse for the web client.
   *
   * @param {object} opts
   * @param {number} [opts.page]        1-based page number
   * @param {number} [opts.perPage]     page size (max 50, AniList limit)
   * @param {string} [opts.type]        manhwa | manhua | manga | one_shot
   * @param {string[]} [opts.genres]    genre names
   * @param {string} [opts.status]      releasing | finished | on_hiatus | cancelled | not_yet_released
   * @param {string} [opts.sort]        popularity | trending | score | newest | title
   * @param {string} [opts.search]      optional text query
   * @param {number} [opts.year]        start year
   */
  async browse({ page = 1, perPage = 24, type, genres = [], status, sort = "popularity", search, year } = {}) {
    const sortMap = {
      popularity: ["POPULARITY_DESC"],
      trending: ["TRENDING_DESC"],
      score: ["SCORE_DESC"],
      newest: ["START_DATE_DESC"],
      oldest: ["START_DATE"],
      title: ["TITLE_ROMAJI"],
      favourites: ["FAVOURITES_DESC"],
    };
    const statusMap = {
      releasing: "RELEASING",
      finished: "FINISHED",
      on_hiatus: "HIATUS",
      cancelled: "CANCELLED",
      not_yet_released: "NOT_YET_RELEASED",
    };

    const variables = {
      page: Math.max(1, Number(page) || 1),
      perPage: Math.min(Math.max(1, Number(perPage) || 24), 50),
      sort: sortMap[String(sort).toLowerCase()] ?? sortMap.popularity,
    };
    if (genres?.length) variables.genreIn = genres;
    if (type && COUNTRY_FOR_TYPE[String(type).toLowerCase()]) {
      variables.country = COUNTRY_FOR_TYPE[String(type).toLowerCase()];
    }
    if (status && statusMap[String(status).toLowerCase()]) {
      variables.status = statusMap[String(status).toLowerCase()];
    }
    if (search) variables.search = String(search);
    if (year) variables.seasonYear = Number(year);

    const data = await gql(BROWSE_QUERY, variables);
    const pageInfo = data?.Page?.pageInfo ?? {};
    return {
      items: (data?.Page?.media ?? []).map(toManga),
      page: {
        current: pageInfo.currentPage ?? variables.page,
        perPage: pageInfo.perPage ?? variables.perPage,
        last: pageInfo.lastPage ?? null,
        total: pageInfo.total ?? null,
        hasNext: Boolean(pageInfo.hasNextPage),
      },
    };
  },
};
