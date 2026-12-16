/**
 * Vercel Serverless Function entry point.
 *
 * vercel.json rewrites every path (except /api itself) here, so Fastify sees
 * the original URL and route params. The module-level app is reused across
 * warm invocations to keep cold starts rare.
 */
import { buildServer } from "../src/server.js";

let appPromise;

async function getApp() {
  if (!appPromise) appPromise = buildServer({ logger: false });
  const app = await appPromise;
  await app.ready();
  return app;
}

export default async function handler(req, res) {
  try {
    const app = await getApp();
    app.server.emit("request", req, res);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ data: null, meta: { error: { code: "internal_error", message: String(err?.message ?? err) } } }));
  }
}
