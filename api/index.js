/**
 * Vercel serverless entry point.
 *
 * Vercel expects a default export that takes (req, res). Fastify can serve that
 * shape, but the instance must be created once and reused across invocations so
 * the warm cache survives between requests.
 *
 * Note: Hobby plan functions time out at 10s by default and start cold with an
 * empty cache. Render or Fly.io is a better fit for chapter scraping; this file
 * exists so the API can still run on Vercel if you prefer it.
 */
import { buildServer } from "../src/server.js";

let app;

async function getApp() {
  if (!app) {
    app = buildServer({ logger: { level: "warn" } });
    await app.ready();
  }
  return app;
}

export default async function handler(req, res) {
  const server = await getApp();
  server.server.emit("request", req, res);
}
