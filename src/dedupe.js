/**
 * Cross-source merging.
 *
 * Two records are considered the same work when they share an external id
 * (MAL/AniList/Kitsu) or when their normalized titles match. Merge order
 * decides which fields win; later, more specific sources fill gaps rather than
 * overwrite good data.
 */
import { normalizeTitle } from "./schema.js";

function identityKeys(record) {
  const keys = new Set();
  if (record.normalizedTitle) keys.add(`title:${record.normalizedTitle}`);
  for (const [name, value] of Object.entries(record.links ?? {})) {
    if (value) keys.add(`${name}:${value}`);
  }
  if (record.source && record.sourceId) keys.add(`src:${record.source}:${record.sourceId}`);
  return keys;
}

function prefer(a, b) {
  if (a === null || a === undefined || a === "") return b;
  if (Array.isArray(a) && a.length === 0) return b;
  return a;
}

export function mergeRecords(primary, secondary) {
  const merged = { ...primary };

  merged.altTitles = [...new Set([...(primary.altTitles ?? []), ...(secondary.altTitles ?? []), secondary.title].filter(Boolean))];
  merged.genres = [...new Set([...(primary.genres ?? []), ...(secondary.genres ?? [])])];
  merged.themes = [...new Set([...(primary.themes ?? []), ...(secondary.themes ?? [])])];
  merged.demographics = [...new Set([...(primary.demographics ?? []), ...(secondary.demographics ?? [])])];

  merged.description = prefer(primary.description, secondary.description);
  merged.type = prefer(primary.type, secondary.type);
  merged.status = prefer(primary.status, secondary.status);
  merged.year = prefer(primary.year, secondary.year);
  merged.contentRating = prefer(primary.contentRating, secondary.contentRating);

  merged.poster = {
    small: prefer(primary.poster?.small, secondary.poster?.small),
    medium: prefer(primary.poster?.medium, secondary.poster?.medium),
    large: prefer(primary.poster?.large, secondary.poster?.large),
  };

  merged.authors = (primary.authors?.length ? primary.authors : secondary.authors) ?? [];
  merged.rating = {
    score: prefer(primary.rating?.score, secondary.rating?.score),
    count: prefer(primary.rating?.count, secondary.rating?.count),
  };
  merged.follows = prefer(primary.follows, secondary.follows);
  merged.links = { ...(secondary.links ?? {}), ...(primary.links ?? {}) };
  merged.sources = [...new Set([...(primary.sources ?? []), ...(secondary.sources ?? [])])];

  // keep a pointer to each source-specific record
  merged.variants = [...(primary.variants ?? []), ...(secondary.variants ?? [])];
  if (!merged.variants.length) {
    merged.variants = [
      { source: primary.source, sourceId: primary.sourceId, url: primary.url },
      { source: secondary.source, sourceId: secondary.sourceId, url: secondary.url },
    ];
  } else if (!merged.variants.some((v) => v.source === secondary.source && v.sourceId === secondary.sourceId)) {
    merged.variants.push({ source: secondary.source, sourceId: secondary.sourceId, url: secondary.url });
  }

  return merged;
}

/**
 * Merge a list of records, keeping the first occurrence's ordering.
 * @param {Array} records
 */
export function mergeAll(records) {
  const buckets = [];
  const index = new Map();

  for (const record of records) {
    const keys = identityKeys(record);
    let target = null;

    for (const key of keys) {
      if (index.has(key)) {
        target = index.get(key);
        break;
      }
    }

    if (target === null) {
      const entry = { ...record, variants: record.variants ?? [{ source: record.source, sourceId: record.sourceId, url: record.url }] };
      buckets.push(entry);
      for (const key of keys) index.set(key, entry);
      continue;
    }

    const merged = mergeRecords(target, record);
    const position = buckets.indexOf(target);
    buckets[position] = merged;
    for (const key of identityKeys(merged)) index.set(key, merged);
  }

  return buckets;
}

export { normalizeTitle };
