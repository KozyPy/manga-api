/**
 * Image URL rewriting.
 *
 * Images are NOT proxied by this API — Render/Vercel egress would be eaten by
 * page bytes. Instead every image URL is rewritten to the Cloudflare Worker
 * proxy, which adds the Referer each source CDN requires and caches at the
 * edge for 30 days.
 *
 *   IMAGE_PROXY_BASE=https://mangashelf-image-proxy.<account>.workers.dev
 *   IMAGE_PROXY=false   -> leave upstream URLs untouched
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

export function proxyBase() {
  const value = process.env.IMAGE_PROXY_BASE ?? "";
  return value.replace(/\/+$/, "");
}

export function proxyEnabled() {
  return process.env.IMAGE_PROXY !== "false" && proxyBase() !== "";
}

/** Hosts we know require a Referer (or are safe to serve from the worker). */
export function isProxyable(url) {
  try {
    const host = new URL(url).host;
    if (REFERERS[host]) return true;
    return Object.keys(REFERERS).some((allowed) => host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

/** Build the worker URL for an image, or return the original if unavailable. */
export function proxify(url) {
  if (!url || !proxyEnabled() || !isProxyable(url)) return url;
  return `${proxyBase()}/img?url=${encodeURIComponent(url)}`;
}

export function allowedHosts() {
  return Object.keys(REFERERS);
}
