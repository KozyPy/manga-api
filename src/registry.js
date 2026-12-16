/**
 * Adapter registry + source resolution.
 */
import { mangafire } from "./adapters/mangafire.js";
import { mangapill } from "./adapters/mangapill.js";
import { mangabuddy } from "./adapters/mangabuddy.js";
import { asuracomic } from "./adapters/asuracomic.js";
import { anilist } from "./adapters/anilist.js";
import { kitsu } from "./adapters/kitsu.js";

export const adapters = {
  mangafire,
  mangapill,
  mangabuddy,
  asuracomic,
  anilist,
  kitsu,
};

export const adapterList = Object.values(adapters);

/** Sources that can actually serve chapters/pages (not metadata-only). */
export const contentSources = adapterList.filter(
  (a) => !a.capabilities.metadataOnly && a.capabilities.chapters,
);

export function getAdapter(id) {
  const adapter = adapters[id];
  if (!adapter) {
    const err = new Error(`Unknown source '${id}'. Known: ${Object.keys(adapters).join(", ")}`);
    err.statusCode = 404;
    err.code = "unknown_source";
    throw err;
  }
  return adapter;
}

export function describeSources() {
  return adapterList.map((a) => ({
    id: a.id,
    label: a.label,
    baseUrl: a.baseUrl,
    capabilities: a.capabilities,
  }));
}

/**
 * Parse a composite id like "mangapill:/chapters/2-11201000/one-piece-chapter-1201"
 * or "mangapill:2". The source is the first segment, the rest is the source id.
 */
export function splitId(raw) {
  const value = String(raw ?? "");
  const idx = value.indexOf(":");
  if (idx <= 0) {
    const err = new Error(`Expected '<source>:<id>', got '${value}'`);
    err.statusCode = 400;
    err.code = "invalid_id";
    throw err;
  }
  return { source: value.slice(0, idx), sourceId: value.slice(idx + 1) };
}
