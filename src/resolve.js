/**
 * Bridge between the metadata catalog (AniList) and the content sources
 * (MangaPill, MangaBuddy, Asura Scans).
 *
 * AniList knows every title but serves no pages. Reading sites serve pages but
 * their search is weak and their metadata is thin. Given an AniList id, this
 * module looks the title up on each content source and returns the best
 * matching record per source, so the reader can offer a source picker.
 *
 * Matching is title based: exact normalized match first, then containment,
 * then token overlap. Threshold is deliberately conservative — a wrong match
 * shows another series' chapters, which is worse than showing no source.
 */
import { adapters } from "./registry.js";
import { normalizeTitle } from "./schema.js";
import { TTL, Cache } from "./cache.js";

const resolveCache = new Cache({ maxEntries: 1000 });
// Conservative: a false positive shows another series' chapters, which is a far
// worse experience than offering no source at all.
const MIN_SCORE = 0.8;

/** Sources that can actually serve chapters and pages. */
const READABLE = ["mangapill", "asuracomic", "mangabuddy"];

function tokens(title) {
  return new Set(
    normalizeTitle(title)
      .split(" ")
      .filter((t) => t.length > 1 && !["the", "a", "an", "of", "to", "in", "and"].includes(t)),
  );
}

/**
 * Similarity between two titles, 0..1.
 *
 * Deliberately strict about qualifiers: "Solo Leveling" and "Solo Leveling
 * Novel" must NOT match, because they are different works on the same site.
 * Extra words in the candidate are penalised unless the base titles are
 * otherwise identical.
 */
export function titleScore(a, b) {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return 0;

  let common = 0;
  for (const t of ta) if (tb.has(t)) common += 1;
  const jaccard = common / (ta.size + tb.size - common);

  // If the candidate merely adds words ("Novel", "Ragnarok", "Season 2"), it is
  // a different work. Only accept when the extra words are ignorable qualifiers.
  const extra = Math.abs(ta.size - tb.size);
  const IGNORABLE = new Set(["manga", "manhwa", "manhua", "comic", "webtoon", "official", "colored"]);
  const extraTokens = ta.size > tb.size ? [...ta].filter((t) => !tb.has(t)) : [...tb].filter((t) => !ta.has(t));
  const onlyIgnorable = extraTokens.length > 0 && extraTokens.every((t) => IGNORABLE.has(t));

  if (extra > 0 && !onlyIgnorable) {
    // Heavy penalty: allow a match only if nearly all tokens overlap anyway,
    // which happens with transliteration differences, not with sequels.
    return jaccard >= 0.9 ? jaccard * 0.85 : 0;
  }

  return jaccard;
}

function pickBest(records, title) {
  let best = null;
  let bestScore = 0;
  for (const record of records) {
    const candidates = [record.title, ...(record.altTitles ?? [])].filter(Boolean);
    let score = 0;
    for (const c of candidates) score = Math.max(score, titleScore(title, c));
    if (score > bestScore) {
      bestScore = score;
      best = record;
    }
  }
  return best && bestScore >= MIN_SCORE ? { record: best, score: Number(bestScore.toFixed(2)) } : null;
}

/** Sources whose detail/chapter routes take a slug rather than a numeric id. */
const SLUG_KEYED = new Set(["mangabuddy", "asuracomic"]);

/**
 * Look up a title on every readable source and return the best match per
 * source, best score first.
 *
 * @param {{ id: string|number, title: string, altTitles?: string[] }} manga
 */
export async function resolveReadable(manga) {
  const key = `resolve:${manga.id}`;
  const cached = resolveCache.get(key);
  if (cached) return cached;

  const titles = [manga.title, ...(manga.altTitles ?? [])].filter(Boolean).slice(0, 3);

  const settled = await Promise.allSettled(
    READABLE.map(async (sourceId) => {
      const adapter = adapters[sourceId];
      if (!adapter?.capabilities.search) return null;

      // Try the main title, then alternate titles if nothing matched well.
      let best = null;
      for (const title of titles) {
        const results = await adapter.search({ q: title, limit: 12 });
        const match = pickBest(results, title);
        if (match && (!best || match.score > best.score)) {
          best = match;
          if (match.score >= 0.99) break;
        }
      }
      if (!best) return null;

      const r = best.record;
      return {
        source: sourceId,
        label: adapter.label,
        mangaId: r.sourceId,
        slug: r.slug,
        // Sources differ: MangaPill keys on its numeric id, MangaBuddy and
        // Asura key on the slug. `readId` is what detail/chapter routes accept.
        readId: SLUG_KEYED.has(sourceId) ? r.slug ?? r.sourceId : r.sourceId,
        title: r.title,
        score: best.score,
        poster: r.poster?.small ?? null,
        url: r.url,
        type: r.type ?? null,
        status: r.status ?? null,
      };
    }),
  );

  const sources = settled
    .filter((s) => s.status === "fulfilled" && s.value)
    .map((s) => s.value)
    .sort((a, b) => b.score - a.score);

  const result = { sources };
  resolveCache.set(key, result, TTL.manga);
  return result;
}
