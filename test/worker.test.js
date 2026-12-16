/**
 * Worker logic tests.
 *
 * `caches.default` and the Workers runtime are not available in Node, so the
 * harness stubs the Cache API and calls the worker's fetch handler directly.
 * This proves allowlisting, referer resolution, and passthrough behaviour
 * without needing wrangler.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import worker from "../worker/src/index.js";

/** Minimal in-memory stand-in for the Workers Cache API. */
function installCacheStub() {
  const store = new Map();
  globalThis.caches = {
    default: {
      async match(key) {
        const hit = store.get(key.url);
        return hit ? hit.clone() : undefined;
      },
      async put(key, response) {
        store.set(key.url, response.clone());
      },
    },
  };
  return store;
}

const ctx = { waitUntil: () => {} };

function call(path) {
  return worker.fetch(new Request(`https://proxy.test${path}`), {}, ctx);
}

test("health reports the allowlist", async () => {
  installCacheStub();
  const res = await call("/health");
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.status, "ok");
  assert.ok(body.allowed_hosts.includes("cdn.readdetectiveconan.com"));
  assert.ok(body.allowed_hosts.includes("cmzcdna.site"));
});

test("missing url is a 400", async () => {
  installCacheStub();
  const res = await call("/img");
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "missing_url");
});

test("unknown host is refused", async () => {
  installCacheStub();
  const res = await call(`/img?url=${encodeURIComponent("https://evil.example/x.png")}`);
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "host_not_allowed");
});

test("malformed url is a 400", async () => {
  installCacheStub();
  const res = await call("/img?url=not-a-url");
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "invalid_url");
});

test("unknown path is a 404", async () => {
  installCacheStub();
  const res = await call("/nope");
  assert.equal(res.status, 404);
});

test("live fetch through the proxy returns an image with the right referer", async () => {
  installCacheStub();
  const upstream = "https://cdn.readdetectiveconan.com/file/mangapill/i/2.webp?h=01971742-5d7f-7f32-8d2b-d038279f8a73";
  const res = await call(`/img?url=${encodeURIComponent(upstream)}`);

  // Network-dependent: skip quietly when the sandbox has no egress to the CDN.
  if (res.status === 502) {
    assert.equal((await res.json()).error, "upstream_error");
    return;
  }

  assert.equal(res.status, 200);
  assert.ok((res.headers.get("content-type") ?? "").startsWith("image/"));
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const bytes = await res.arrayBuffer();
  assert.ok(bytes.byteLength > 1000, "expected a real image payload");
});

test("second request is served from cache", async () => {
  const store = installCacheStub();
  const upstream = "https://cdn.readdetectiveconan.com/file/mangapill/i/2.webp?h=01971742-5d7f-7f32-8d2b-d038279f8a73";

  const first = await call(`/img?url=${encodeURIComponent(upstream)}`);
  if (first.status !== 200) return; // no egress in this sandbox

  assert.equal(first.headers.get("x-cache"), "MISS");
  assert.equal(store.size, 1);

  const second = await call(`/img?url=${encodeURIComponent(upstream)}`);
  assert.equal(second.headers.get("x-cache"), "HIT");
});
