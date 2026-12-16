/**
 * Shared HTTP client.
 *
 * One place for: browser-ish headers, per-host rate limiting, retry with
 * exponential backoff and jitter, timeouts, and a circuit breaker so a dead
 * source cannot drag the whole API down.
 */

const USER_AGENTS = [
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0",
];

export function randomUA() {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Token bucket, one per host. */
class Bucket {
  constructor({ ratePerSec, burst }) {
    this.rate = ratePerSec;
    this.capacity = burst;
    this.tokens = burst;
    this.last = Date.now();
  }

  take() {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < 1) {
      const waitMs = Math.ceil(((1 - this.tokens) / this.rate) * 1000);
      return waitMs;
    }
    this.tokens -= 1;
    return 0;
  }
}

/** Simple consecutive-failure circuit breaker. */
class Breaker {
  constructor({ threshold = 5, cooldownMs = 60_000 }) {
    this.threshold = threshold;
    this.cooldownMs = cooldownMs;
    this.failures = 0;
    this.openedAt = 0;
  }

  get state() {
    if (this.openedAt === 0) return "closed";
    if (Date.now() - this.openedAt >= this.cooldownMs) return "half-open";
    return "open";
  }

  allow() {
    return this.state !== "open";
  }

  success() {
    this.failures = 0;
    this.openedAt = 0;
  }

  failure() {
    this.failures += 1;
    if (this.failures >= this.threshold) {
      this.openedAt = Date.now();
      this.failures = 0;
    }
  }
}

const buckets = new Map();
const breakers = new Map();

function bucketFor(host) {
  if (!buckets.has(host)) buckets.set(host, new Bucket({ ratePerSec: 3, burst: 6 }));
  return buckets.get(host);
}

function breakerFor(host) {
  if (!breakers.has(host)) breakers.set(host, new Breaker({}));
  return breakers.get(host);
}

export class HttpError extends Error {
  constructor(message, { status = 0, host = null, body = null } = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.host = host;
    this.body = body;
  }
}

/**
 * @param {string} url
 * @param {object} [opts]
 * @param {number} [opts.retries] total attempts = retries + 1
 * @param {number} [opts.timeout] ms
 * @param {Record<string,string>} [opts.headers]
 * @param {"json"|"text"|"buffer"} [opts.as]
 * @param {boolean} [opts.rateLimited] set false to skip the per-host token bucket
 */
export async function request(url, opts = {}) {
  const {
    retries = 2,
    timeout = 15_000,
    headers = {},
    as = "text",
    method = "GET",
    body,
    referer,
    rateLimited = true,
  } = opts;

  const host = new URL(url).host;
  const breaker = breakerFor(host);
  if (!breaker.allow()) {
    throw new HttpError(`Circuit open for ${host}`, { host, status: 503 });
  }

  const finalHeaders = {
    "user-agent": randomUA(),
    accept: as === "json" ? "application/json, text/plain, */*" : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "accept-language": "en-US,en;q=0.9",
    "cache-control": "no-cache",
    ...(referer ? { referer } : {}),
    ...headers,
  };

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (rateLimited) {
      const waitMs = bucketFor(host).take();
      if (waitMs > 0) await sleep(waitMs);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetch(url, {
        method,
        headers: finalHeaders,
        body,
        signal: controller.signal,
        redirect: "follow",
      });

      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get("retry-after"));
        const backoff = Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : 400 * 2 ** attempt + Math.random() * 300;
        lastError = new HttpError(`Upstream ${res.status} for ${url}`, { status: res.status, host });
        if (attempt < retries) {
          await sleep(backoff);
          continue;
        }
        breaker.failure();
        throw lastError;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new HttpError(`Upstream ${res.status} for ${url}`, { status: res.status, host, body: text.slice(0, 300) });
      }

      breaker.success();
      if (as === "json") return await res.json();
      if (as === "buffer") return Buffer.from(await res.arrayBuffer());
      return await res.text();
    } catch (err) {
      lastError = err;
      if (err?.name === "AbortError") {
        lastError = new HttpError(`Timeout for ${url}`, { host, status: 504 });
      }
      if (attempt < retries) {
        await sleep(400 * 2 ** attempt + Math.random() * 300);
        continue;
      }
      breaker.failure();
      throw lastError;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}

export function health() {
  return {
    hosts: Object.fromEntries(
      [...buckets.keys()].map((host) => [host, { breaker: breakerFor(host).state, tokens: Math.round(bucketFor(host).tokens) }]),
    ),
  };
}
