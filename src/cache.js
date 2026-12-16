/**
 * In-process TTL cache with single-flight de-duplication.
 *
 * Deliberately dependency-free: a Map plus expiry timestamps is enough for a
 * single-node deployment, and it keeps the container image small. Swapping in
 * Redis later only means reimplementing get/set.
 */
export class Cache {
  #store = new Map();
  #inflight = new Map();
  #bytes = 0;

  constructor({ maxEntries = 5000, maxBytes = Infinity, sizeOf = null } = {}) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.sizeOf = typeof sizeOf === "function" ? sizeOf : null;
  }

  #sizeOf(value) {
    return this.sizeOf ? this.sizeOf(value) : 1;
  }

  #drop(key) {
    const entry = this.#store.get(key);
    if (!entry) return;
    this.#store.delete(key);
    this.#bytes -= entry.bytes;
  }

  get(key) {
    const hit = this.#store.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
      this.#drop(key);
      return undefined;
    }
    return hit.value;
  }

  set(key, value, ttlMs) {
    const bytes = this.#sizeOf(value);
    // Never let a single oversized value blow the memory budget.
    if (bytes > this.maxBytes) return value;
    if (this.#store.has(key)) this.#drop(key);
    while (this.#store.size >= this.maxEntries || this.#bytes + bytes > this.maxBytes) {
      // Cheap eviction: drop the oldest insertion.
      const oldest = this.#store.keys().next().value;
      if (oldest === undefined) break;
      this.#drop(oldest);
    }
    this.#store.set(key, { value, expiresAt: Date.now() + ttlMs, bytes });
    this.#bytes += bytes;
    return value;
  }

  /**
   * Return cached value, or run `producer` once even if many callers race.
   * Concurrent callers for the same key share a single upstream request.
   */
  async wrap(key, ttlMs, producer) {
    const cached = this.get(key);
    if (cached !== undefined) return { value: cached, cached: true };

    if (this.#inflight.has(key)) {
      return { value: await this.#inflight.get(key), cached: true };
    }

    const task = (async () => {
      try {
        const value = await producer();
        this.set(key, value, ttlMs);
        return value;
      } finally {
        this.#inflight.delete(key);
      }
    })();

    this.#inflight.set(key, task);
    return { value: await task, cached: false };
  }

  stats() {
    return {
      entries: this.#store.size,
      inflight: this.#inflight.size,
      maxEntries: this.maxEntries,
      bytes: this.#bytes,
      ...(Number.isFinite(this.maxBytes) ? { maxBytes: this.maxBytes } : {}),
    };
  }
}

export const TTL = {
  trending: 10 * 60_000,
  search: 5 * 60_000,
  manga: 6 * 60 * 60_000,
  chapters: 30 * 60_000,
  pages: 60 * 60_000,
  meta: 24 * 60 * 60_000,
};
