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

  constructor({ maxEntries = 5000 } = {}) {
    this.maxEntries = maxEntries;
  }

  get(key) {
    const hit = this.#store.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
      this.#store.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key, value, ttlMs) {
    if (this.#store.size >= this.maxEntries) {
      // Cheap eviction: drop the oldest insertion.
      const oldest = this.#store.keys().next().value;
      if (oldest !== undefined) this.#store.delete(oldest);
    }
    this.#store.set(key, { value, expiresAt: Date.now() + ttlMs });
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
    return { entries: this.#store.size, inflight: this.#inflight.size, maxEntries: this.maxEntries };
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
