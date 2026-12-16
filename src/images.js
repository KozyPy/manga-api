/**
 * Image proxy selection.
 *
 * Three modes, resolved at request time:
 *
 *   worker  IMAGE_PROXY_BASE is set -> rewrite image URLs to your Cloudflare
 *           Worker (worker/src/index.js). This is the production path: image
 *           bytes never touch Render/Vercel egress.
 *
 *   local   No IMAGE_PROXY_BASE and NODE_ENV !== "production" -> the API serves
 *           images itself at GET /v1/image. Works out of the box for local dev.
 *
 *   off     IMAGE_PROXY=false, or production without a worker -> raw upstream
 *           URLs are returned unchanged. MangaPill covers will 403 in a browser
 *           until you deploy the worker and set IMAGE_PROXY_BASE.
 */

const REFERERS = {
  "cdn.readdetectiveconan.com": "https://mangapill.com/",
  "cdn.asurascans.com": "https://asuracomic.net/",
  "rx.comizy.io": "https://mangabuddy.com/",
  "cmzcdna.site": "https://mangabuddy.com/",
  "cmzcdnb.site": "https://mangabuddy.com/",
  "s.mfcdn.nl": "https://mangafire.to/",
  "media.kitsu.app": "https://kitsu.io/",
  "s4.anilist.co": "https://anilist.co/",
};

export function proxyMode() {
  if (process.env.IMAGE_PROXY === "false") return "off";
  if (process.env.IMAGE_PROXY_BASE) return "worker";
  if (process.env.NODE_ENV === "production") return "off";
  return "local";
}

/** Hosts that need (or are safe to serve with) a source Referer. */
export function isProxyable(url) {
  try {
    const host = new URL(url).host;
    if (REFERERS[host]) return true;
    return Object.keys(REFERERS).some((allowed) => host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

export function refererFor(url) {
  try {
    const host = new URL(url).host;
    if (REFERERS[host]) return REFERERS[host];
    for (const [allowed, referer] of Object.entries(REFERERS)) {
      if (host.endsWith(`.${allowed}`)) return referer;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Build the public image URL for an upstream image.
 * @param {string} url      upstream image URL
 * @param {string} apiBase  origin of this API, used in local mode
 */
export function proxify(url, apiBase = "") {
  if (!url) return url;
  const mode = proxyMode();
  if (mode === "off" || !isProxyable(url)) return url;

  if (mode === "worker") {
    const base = String(process.env.IMAGE_PROXY_BASE ?? "").replace(/\/+$/, "");
    return `${base}/img?url=${encodeURIComponent(url)}`;
  }

  // local mode: this API serves the bytes
  if (!apiBase) return url;
  return `${apiBase.replace(/\/+$/, "")}/v1/image?url=${encodeURIComponent(url)}`;
}

export function proxyBase() {
  return String(process.env.IMAGE_PROXY_BASE ?? "").replace(/\/+$/, "");
}

export function allowedHosts() {
  return Object.keys(REFERERS);
}
