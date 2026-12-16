/** Small HTML helpers. No DOM dependency: sources are simple enough for regex/replace. */

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  "#39": "'", "#34": '"', hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘",
  ldquo: "“", rdquo: "”",
};

export function decodeEntities(value) {
  return String(value ?? "").replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code) => {
    const key = code.toLowerCase();
    if (ENTITIES[key]) return ENTITIES[key];
    if (key.startsWith("#x")) return String.fromCodePoint(Number.parseInt(key.slice(2), 16));
    if (key.startsWith("#")) return String.fromCodePoint(Number.parseInt(key.slice(1), 10));
    return match;
  });
}

/** Decode an HTML attribute that was itself entity-encoded (Astro/Next embeds). */
export function decodeAttribute(value) {
  return decodeEntities(value);
}

export function stripTags(html) {
  return decodeEntities(
    String(html ?? "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function attr(tag, name) {
  const re = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = tag.match(re);
  if (!m) return null;
  return decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
}

export function firstMatch(html, re) {
  const m = re.exec(html);
  return m ? m[1] : null;
}

/** Pull the JSON payload out of a Next.js `__NEXT_DATA__` script block. */
export function nextData(html) {
  const m = html.match(/<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

/**
 * Astro serializes island props with a tagged-array encoding:
 *   [0, value] = scalar, [1, [..]] = array, [0, {..}] inside arrays, etc.
 * `parseAstroProps` unwraps it back to plain JS.
 */
export function parseAstroProps(encoded) {
  if (!encoded) return null;
  let raw;
  try {
    raw = JSON.parse(decodeAttribute(encoded));
  } catch {
    return null;
  }
  return unwrap(raw);
}

function unwrap(node) {
  if (Array.isArray(node) && node.length === 2 && typeof node[0] === "number") {
    const [tag, value] = node;
    if (tag === 1 && Array.isArray(value)) return value.map(unwrap);
    if (tag === 0) {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unwrap(v)]));
      }
      return value;
    }
  }
  if (Array.isArray(node)) return node.map(unwrap);
  if (node && typeof node === "object") {
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, unwrap(v)]));
  }
  return node;
}

/** Find every `<astro-island ...>` opening tag and return its props. */
export function astroIslands(html) {
  const out = [];
  const re = /<astro-island\b[^>]*>/g;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[0];
    const props = parseAstroProps(attr(tag, "props"));
    out.push({
      component: attr(tag, "component-url"),
      props,
    });
  }
  return out;
}

export function absoluteUrl(base, href) {
  if (!href) return null;
  try {
    return new URL(href, base).toString();
  } catch {
    return null;
  }
}

export function uniq(values) {
  return [...new Set(values.filter(Boolean))];
}
