/**
 * Image host reachability checks.
 *
 * Source CDNs change their hotlink rules without warning. This probes one
 * known-good image per host and reports whether the proxy can actually fetch
 * it, so operators can tell "the API is broken" apart from "this CDN blocked
 * us today".
 */
import { refererFor } from "./images.js";

/** One small, stable sample image per CDN. */
const SAMPLES = {
  "cdn.readdetectiveconan.com": "https://cdn.readdetectiveconan.com/file/mangapill/i/2.webp",
  "cdn.asurascans.com":
    "https://cdn.asurascans.com/asura-images/covers/the-former-pastor-s-otherworldly-life.e338a2.webp",
  "rx.comizy.io": "https://rx.comizy.io/covers/571048136b90.webp",
  "s.mfcdn.nl": "https://s.mfcdn.nl/images/poster/3/84/384d31b4cf530f60ba1642d412b0eb18@100.webp",
  "media.kitsu.app": "https://media.kitsu.app/manga/38/poster_image/small-856c6f25c6a57d4f1d4570bb578af520.jpeg",
  "s4.anilist.co": "https://s4.anilist.co/file/anilistcdn/media/manga/cover/small/bx30013-BeslEMqiPhlk.jpg",
};

const CACHE_MS = 10 * 60_000;
let lastCheck = null;

/**
 * Probe every host with the same headers the proxy uses.
 * @param {{ force?: boolean }} [opts]
 */
export async function checkHosts({ force = false } = {}) {
  if (!force && lastCheck && Date.now() - lastCheck.at < CACHE_MS) {
    return lastCheck.result;
  }

  const entries = await Promise.all(
    Object.entries(SAMPLES).map(async ([host, url]) => {
      const started = Date.now();
      const referer = refererFor(url);
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12_000);
        const res = await fetch(url, {
          headers: {
            accept: "image/avif,image/webp,image/png,image/jpeg,*/*",
            "user-agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            ...(referer ? { referer } : {}),
          },
          signal: controller.signal,
        });
        clearTimeout(timer);

        const contentType = res.headers.get("content-type") ?? "";
        const ok = res.ok && contentType.startsWith("image/");
        return [
          host,
          {
            ok,
            status: res.status,
            content_type: contentType.split(";")[0] || null,
            ms: Date.now() - started,
            ...(ok ? {} : { reason: res.status === 403 ? "hotlink_blocked" : "upstream_error" }),
          },
        ];
      } catch (err) {
        return [
          host,
          {
            ok: false,
            status: 0,
            content_type: null,
            ms: Date.now() - started,
            reason: err?.name === "AbortError" ? "timeout" : "network_error",
          },
        ];
      }
    }),
  );

  const result = Object.fromEntries(entries);
  const okCount = entries.filter(([, v]) => v.ok).length;
  lastCheck = {
    at: Date.now(),
    result: {
      checked_at: new Date().toISOString(),
      healthy: okCount,
      total: entries.length,
      hosts: result,
    },
  };
  return lastCheck.result;
}
