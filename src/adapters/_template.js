/**
 * Adapter template. Copy to src/adapters/<source>.js and fill in the methods
 * your source supports. Delete the ones it does not and set the matching
 * capability flag to false.
 *
 * Contract:
 *  - `trending`, `search` -> array of canonical manga records
 *  - `getManga`           -> single canonical manga record
 *  - `getChapters`        -> array of canonical chapter records
 *  - `getPages`           -> array of absolute image URLs
 *
 * Return [] rather than throwing when a listing is simply empty.
 */
import { request } from "../http.js";
import { manga, chapter } from "../schema.js";

const BASE = "https://example.com";

export const example = {
  id: "example",
  label: "Example",
  baseUrl: BASE,
  capabilities: {
    trending: false,
    search: false,
    detail: false,
    chapters: false,
    pages: false,
    genres: false,
    metadataOnly: false,
  },

  async trending({ limit = 30 } = {}) {
    const html = await request(`${BASE}/popular`, { referer: `${BASE}/` });
    void html;
    return [];
  },

  async search({ q, limit = 20 } = {}) {
    const html = await request(`${BASE}/search?q=${encodeURIComponent(q)}`, { referer: `${BASE}/` });
    void html;
    return [];
  },

  async getManga({ id, slug }) {
    const html = await request(`${BASE}/manga/${slug}`, { referer: `${BASE}/` });
    void html;
    return manga({
      source: "example",
      sourceId: id,
      slug,
      title: "Title",
      url: `${BASE}/manga/${slug}`,
    });
  },

  async getChapters({ id, slug }) {
    const html = await request(`${BASE}/manga/${slug}`, { referer: `${BASE}/` });
    void html;
    return [
      chapter({
        source: "example",
        sourceId: "/chapter/1",
        mangaId: `example:${id}`,
        number: 1,
        title: "Chapter 1",
        url: `${BASE}/manga/${slug}/chapter/1`,
      }),
    ];
  },

  async getPages({ chapterPath }) {
    const url = chapterPath.startsWith("http") ? chapterPath : `${BASE}${chapterPath}`;
    const html = await request(url, { referer: `${BASE}/` });
    void html;
    return [];
  },
};
