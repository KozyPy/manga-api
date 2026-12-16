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
  // MangaBuddy moved to comizy.io; the old mangabuddy.com referer now gets a
  // Cloudflare 403 from these CDNs.
  "rx.comizy.io": "https://comizy.io/",
  "cmzcdna.site": "https://comizy.io/",
  "cmzcdnb.site": "https://comizy.io/",
  "s.mfcdn.nl": "https://mangafire.to/",
};

/**
 * Image hosts that serve fine as plain hotlinks: they send permissive CORS
 * headers and need no Referer. Proxying them would only add a hop and burn
 * proxy bandwidth, so `proxify()` leaves them alone in every mode.
 */
const DIRECT_HOSTS = ["s4.anilist.co", "media.kitsu.app"];

function isDirect(url) {
  try {
    const host = new URL(url).host;
    return DIRECT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

export function proxyMode() {
  const flag = String(process.env.IMAGE_PROXY ?? "").toLowerCase();
  if (flag === "false" || flag === "off") return "off";
  if (process.env.IMAGE_PROXY_BASE) return "worker";
  // Explicit local mode lets a serverless deployment (Vercel) act as its own
  // image proxy even though NODE_ENV is "production".
  if (flag === "local") return "local";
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
  if (mode === "off" || isDirect(url) || !isProxyable(url)) return url;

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
