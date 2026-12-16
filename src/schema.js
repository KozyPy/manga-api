/**
 * Canonical schema helpers.
 *
 * Every adapter emits raw source data. These builders coerce it into the single
 * shape the public API exposes, so a consumer never has to care which site a
 * record came from.
 */

/** Normalize a title for cross-source matching. */
export function normalizeTitle(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function str(value) {
  if (value === null || value === undefined) return null;
  const out = String(value).replace(/\s+/g, " ").trim();
  return out === "" ? null : out;
}

function num(value) {
  if (value === null || value === undefined || value === "") return null;
  const out = Number(value);
  return Number.isFinite(out) ? out : null;
}

function arr(value) {
  if (Array.isArray(value)) return value.filter((v) => v !== null && v !== undefined);
  if (value === null || value === undefined) return [];
  return [value];
}

/** Build a poster triple, filling missing sizes from whatever is available. */
export function poster({ small, medium, large } = {}) {
  const best = str(large) ?? str(medium) ?? str(small);
  return {
    small: str(small) ?? best,
    medium: str(medium) ?? best,
    large: str(large) ?? best,
  };
}

export function chapterRef({ number, title, updatedAt } = {}) {
  return {
    number: num(number),
    title: str(title),
    updatedAt: str(updatedAt),
  };
}

/**
 * Canonical manga record.
 * `sources` accumulates as records are merged across adapters.
 */
export function manga(input = {}) {
  const source = str(input.source);
  const sourceId = str(input.sourceId);
  const title = str(input.title) ?? "Untitled";

  const record = {
    id: `${source}:${sourceId}`,
    source,
    sourceId,
    slug: str(input.slug),
    title,
    normalizedTitle: normalizeTitle(title),
    altTitles: arr(input.altTitles).map(str).filter(Boolean),
    description: str(input.description),
    type: str(input.type),
    status: str(input.status),
    year: num(input.year),
    contentRating: str(input.contentRating),
    poster: poster(input.poster),
    genres: arr(input.genres).map(str).filter(Boolean),
    themes: arr(input.themes).map(str).filter(Boolean),
    demographics: arr(input.demographics).map(str).filter(Boolean),
    authors: arr(input.authors)
      .map((a) => (typeof a === "string" ? { name: a, role: null } : { name: str(a?.name), role: str(a?.role) }))
      .filter((a) => a.name),
    rating: {
      score: num(input.rating?.score),
      count: num(input.rating?.count),
    },
    follows: num(input.follows),
    links: Object.fromEntries(
      Object.entries(input.links ?? {})
        .map(([k, v]) => [k, str(v)])
        .filter(([, v]) => v),
    ),
    latestChapter: chapterRef(input.latestChapter),
    url: str(input.url),
    sources: arr(input.sources ?? source).filter(Boolean),
  };

  // Optional presentation fields. Only emitted when the adapter supplies them,
  // so metadata-only sources like AniList can hand the web client banners,
  // chapter counts and relations without changing the core contract.
  if (input.banner) record.banner = str(input.banner);
  if (input.accentColor) record.accentColor = str(input.accentColor);
  if (input.totalChapters != null) record.totalChapters = num(input.totalChapters);
  if (input.totalVolumes != null) record.totalVolumes = num(input.totalVolumes);
  if (input.country) record.country = str(input.country);
  if (input.format) record.format = str(input.format);
  if (Array.isArray(input.relations) && input.relations.length) record.relations = input.relations;
  if (input.rank != null) record.rank = num(input.rank);

  return record;
}

export function chapter(input = {}) {
  const source = str(input.source);
  const sourceId = str(input.sourceId);
  return {
    id: `${source}:${sourceId}`,
    source,
    sourceId,
    mangaId: str(input.mangaId),
    number: num(input.number),
    title: str(input.title),
    volume: num(input.volume),
    language: str(input.language) ?? "en",
    pages: arr(input.pages).map(str).filter(Boolean),
    publishedAt: str(input.publishedAt),
    url: str(input.url),
  };
}

/** Uniform success envelope. */
export function envelope(data, meta = {}) {
  return { data, meta: { ...meta, error: null } };
}
