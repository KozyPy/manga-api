import { test } from "node:test";
import assert from "node:assert/strict";

import { manga, chapter, normalizeTitle, poster } from "../src/schema.js";
import { mergeAll } from "../src/dedupe.js";
import { decodeEntities, stripTags, parseAstroProps } from "../src/html.js";
import { proxify, isProxyable, proxyMode } from "../src/images.js";

test("manga normalizes fields and builds a composite id", () => {
  const record = manga({
    source: "test",
    sourceId: 42,
    title: "  Solo   Leveling ",
    altTitles: ["Na Honjaman Level Up", null],
    genres: ["Action", null, "Fantasy"],
    rating: { score: "8.5", count: "1000" },
    poster: { medium: "m.jpg" },
  });

  assert.equal(record.id, "test:42");
  assert.equal(record.title, "Solo Leveling");
  assert.equal(record.normalizedTitle, "solo leveling");
  assert.deepEqual(record.altTitles, ["Na Honjaman Level Up"]);
  assert.deepEqual(record.genres, ["Action", "Fantasy"]);
  assert.equal(record.rating.score, 8.5);
  assert.equal(record.rating.count, 1000);
  // missing sizes fall back to the best available
  assert.equal(record.poster.small, "m.jpg");
  assert.equal(record.poster.large, "m.jpg");
});

test("chapter keeps numeric fields numeric", () => {
  const c = chapter({ source: "test", sourceId: "/c/1", number: "12.5", volume: "2", pages: ["a", null, "b"] });
  assert.equal(c.number, 12.5);
  assert.equal(c.volume, 2);
  assert.deepEqual(c.pages, ["a", "b"]);
  assert.equal(c.language, "en");
});

test("normalizeTitle strips punctuation and accents", () => {
  assert.equal(normalizeTitle("Ōkami-san & Her Seven Companions!"), "okami san her seven companions");
});

test("poster prefers the largest available", () => {
  assert.deepEqual(poster({ small: "s", large: "l" }), { small: "s", medium: "l", large: "l" });
});

test("mergeAll dedupes by normalized title across sources", () => {
  const a = manga({ source: "one", sourceId: "1", title: "One Piece", year: 1997 });
  const b = manga({ source: "two", sourceId: "x", title: "one piece", description: "desc" });
  const merged = mergeAll([a, b]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].title, "One Piece");
  assert.equal(merged[0].description, "desc"); // gap filled from secondary
  assert.deepEqual(merged[0].sources.sort(), ["one", "two"]);
  assert.equal(merged[0].variants.length, 2);
});

test("mergeAll keeps distinct titles separate", () => {
  const a = manga({ source: "one", sourceId: "1", title: "One Piece" });
  const b = manga({ source: "one", sourceId: "2", title: "One Punch Man" });
  assert.equal(mergeAll([a, b]).length, 2);
});

test("mergeAll links records sharing an external id", () => {
  const a = manga({ source: "one", sourceId: "1", title: "Different Name", links: { mal: "https://myanimelist.net/manga/13" } });
  const b = manga({ source: "two", sourceId: "2", title: "Another Name", links: { mal: "https://myanimelist.net/manga/13" } });
  assert.equal(mergeAll([a, b]).length, 1);
});

test("decodeEntities handles named and numeric entities", () => {
  assert.equal(decodeEntities("Tom &amp; Jerry &#34;x&#34; &#x41;"), 'Tom & Jerry "x" A');
});

test("stripTags turns markup into text", () => {
  assert.equal(stripTags("<p>Hello<br>World</p><p>Again</p>"), "Hello\nWorld\nAgain");
});

test("parseAstroProps unwraps the tagged array encoding", () => {
  const encoded = JSON.stringify({
    title: [0, "Hello"],
    items: [1, [[0, { id: [0, 7], name: [0, "Seven"] }]]],
    flag: [0, true],
  });
  const parsed = parseAstroProps(encoded);
  assert.equal(parsed.title, "Hello");
  assert.equal(parsed.flag, true);
  assert.deepEqual(parsed.items, [{ id: 7, name: "Seven" }]);
});

test("image proxy allowlists known CDN hosts", () => {
  assert.equal(isProxyable("https://cdn.readdetectiveconan.com/file/x.webp"), true);
  assert.equal(isProxyable("https://example.com/x.webp"), false);
});

test("proxyMode: worker when IMAGE_PROXY_BASE is set", () => {
  process.env.IMAGE_PROXY_BASE = "https://worker.example.workers.dev";
  delete process.env.IMAGE_PROXY;
  assert.equal(proxyMode(), "worker");
  delete process.env.IMAGE_PROXY_BASE;
});

test("proxyMode: local in development, off in production", () => {
  delete process.env.IMAGE_PROXY_BASE;
  delete process.env.IMAGE_PROXY;

  const prev = process.env.NODE_ENV;
  delete process.env.NODE_ENV;
  assert.equal(proxyMode(), "local");

  process.env.NODE_ENV = "production";
  assert.equal(proxyMode(), "off");

  process.env.NODE_ENV = prev;
});

test("proxyMode: IMAGE_PROXY=local forces local proxy in production (Vercel)", () => {
  delete process.env.IMAGE_PROXY_BASE;
  const prevNode = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  process.env.IMAGE_PROXY = "local";
  assert.equal(proxyMode(), "local");
  delete process.env.IMAGE_PROXY;
  process.env.NODE_ENV = prevNode;
});

test("proxyMode: IMAGE_PROXY=false disables proxying everywhere", () => {
  process.env.IMAGE_PROXY = "false";
  process.env.IMAGE_PROXY_BASE = "https://worker.example.workers.dev";
  assert.equal(proxyMode(), "off");
  delete process.env.IMAGE_PROXY;
  delete process.env.IMAGE_PROXY_BASE;
});

test("proxify in local mode points at this API's /v1/image", () => {
  delete process.env.IMAGE_PROXY_BASE;
  delete process.env.IMAGE_PROXY;
  const out = proxify("https://cdn.readdetectiveconan.com/file/x.webp", "http://localhost:3000");
  assert.ok(out.startsWith("http://localhost:3000/v1/image?url="), out);
});

test("proxify in worker mode points at the worker", () => {
  process.env.IMAGE_PROXY_BASE = "https://worker.example.workers.dev/";
  const out = proxify("https://cdn.readdetectiveconan.com/file/x.webp", "http://localhost:3000");
  assert.ok(out.startsWith("https://worker.example.workers.dev/img?url="), out);
  delete process.env.IMAGE_PROXY_BASE;
});

test("proxify leaves unknown hosts alone in every mode", () => {
  const url = "https://example.com/x.png";
  assert.equal(proxify(url, "http://localhost:3000"), url);
  process.env.IMAGE_PROXY_BASE = "https://worker.example.workers.dev";
  assert.equal(proxify(url, "http://localhost:3000"), url);
  delete process.env.IMAGE_PROXY_BASE;
});
