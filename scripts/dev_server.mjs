// Local stand-in for Vercel, for testing the analytics end to end without an account:
//   node scripts/dev_server.mjs [port]      then open http://localhost:3000 and http://localhost:3000/stats
// Serves the site with the headers from vercel.json (so the CSP is enforced), runs the real api/*.mjs handlers,
// and keeps the counters in memory (scripts/fake_redis.mjs). Stats key: "devkey". Not deployed (scripts/ is in .vercelignore).
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createFakeRedis } from "./fake_redis.mjs";

const root = path.resolve(import.meta.dirname, "..");
const port = Number(process.argv[2]) || 3000;
const fake = createFakeRedis();

// fake Upstash REST endpoint: POST /pipeline with a JSON array of commands
const redisServer = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  res.setHeader("Content-Type", "application/json");
  if (process.env.DEBUG_COLLECT && req.url === "/pipeline" && !body.includes('"HGETALL"') && !body.includes('"ZCOUNT"')) console.log("redis   <-", body.slice(0, 300));
  try { res.end(JSON.stringify(JSON.parse(body).map(c => ({ result: fake.run(c) })))); }
  catch (e) { res.statusCode = 400; res.end(JSON.stringify({ error: e.message })); }
}).listen(0, "127.0.0.1");
await new Promise(r => redisServer.once("listening", r));
process.env.KV_REST_API_URL = `http://127.0.0.1:${redisServer.address().port}`;
process.env.KV_REST_API_TOKEN = "dev";
process.env.STATS_KEY = "devkey";
process.env.VISITOR_SALT = "dev-salt";

// SEED=1: fill 60 days of made-up traffic so the charts and lists can be judged by eye (deterministic, not stored anywhere)
if (process.env.SEED) {
  const { eventCommands, parseEvent } = await import("../api/_shared.mjs");
  let x = 7; const rnd = () => ((x = (x * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const pick = (items, weights) => { let r = rnd() * weights.reduce((a, b) => a + b, 0); return items[weights.findIndex(w => (r -= w) < 0)]; };
  const day0 = Date.now();
  for (let d = 59; d >= 0; d--) {
    const visits = Math.round((40 + (60 - d) * 2.5) * (0.7 + rnd() * 0.6));  // growing, with noise
    for (let v = 0; v < visits; v++) {
      const hour = pick([...Array(24).keys()], [1, 1, 1, 1, 2, 4, 8, 14, 10, 6, 5, 5, 6, 6, 5, 6, 8, 10, 7, 5, 3, 2, 1, 1]);
      const now = day0 - d * 86400e3 - (24 - hour) * 3600e3 + rnd() * 3600e3 + 3600e3;
      const ctx = { prefix: "a:development:", now, vid: `v${d}-${v}`, country: pick(["GE", "GE", "GE", "RU", "AM", "AZ", "UA", "TR", "DE"], [80, 0, 0, 6, 4, 3, 3, 2, 2]) };
      const run = raw => eventCommands(parseEvent(raw), ctx).forEach(c => fake.run(c));
      run({ t: "view", tab: "dashboard", dev: pick(["phone", "desktop", "tablet"], [70, 25, 5]), lang: pick(["en", "ka", "ru"], [35, 50, 15]),
            ref: pick(["", "google.com", "facebook.com", "t.me", "instagram.com", "bing.com"], [40, 30, 12, 8, 6, 4]), nu: rnd() < 0.6 ? 1 : 0, sa: rnd() < 0.08 ? 1 : 0 });
      if (rnd() < 0.25) run({ t: "tab", tab: "sources" });
      if (rnd() < 0.08) run({ t: "tab", tab: "settings" });
      if (rnd() < 0.5) run({ t: "fuel", fuel: pick(["bestDiesel", "euroDiesel", "super", "premium", "petrol"], [40, 12, 20, 10, 18]) });
      if (rnd() < 0.15) run({ t: "feat", feat: pick(["card_hero", "self_hero", "card_gap", "self_gap", "lang_change", "settings_change"], [8, 3, 4, 2, 5, 3]) });
      run({ t: "end", n: pick([1, 2, 3, 4, 5], [20, 25, 25, 15, 15]), s: pick([4, 20, 45, 120, 400], [30, 25, 20, 15, 10]) });
    }
  }
  console.log("seeded 60 days of made-up traffic");
}

const handlers = { "/api/collect": await import("../api/collect.mjs"), "/api/stats": await import("../api/stats.mjs") };
const globalHeaders = JSON.parse(await readFile(path.join(root, "vercel.json"), "utf8")).headers[0].headers;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
  ".webmanifest": "application/manifest+json", ".txt": "text/plain; charset=utf-8", ".json": "application/json" };
const PUBLIC = /^\/(index\.html|stats\.html|app\.js|map\.js|electric\.js|i18n\.js|stats\.js|track\.js|robots\.txt|site\.webmanifest|assets\/.+|data\/.+)$/;

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  for (const h of globalHeaders) res.setHeader(h.key, h.value);
  try {
    if (handlers[url.pathname]) {
      const handler = handlers[url.pathname][req.method];
      if (!handler) { res.statusCode = 405; return res.end(); }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      if (process.env.DEBUG_COLLECT && url.pathname === "/api/collect") console.log("collect <-", Buffer.concat(chunks).toString(), `[origin=${req.headers.origin} site=${req.headers["sec-fetch-site"]} mode=${req.headers["sec-fetch-mode"]} ua=${(req.headers["user-agent"] || "").slice(-45)}]`);
      const t0 = Date.now();
      const out = await handler(new Request(url, { method: req.method, headers, body: req.method === "GET" ? undefined : Buffer.concat(chunks) }));
      if (process.env.DEBUG_COLLECT && url.pathname === "/api/collect") console.log(`handler -> ${out.status} in ${Date.now() - t0} ms, socket destroyed: ${req.socket.destroyed}`);
      res.statusCode = out.status;
      out.headers.forEach((v, k) => res.setHeader(k, v));
      return res.end(Buffer.from(await out.arrayBuffer()));
    }
    const route = url.pathname === "/" ? "/index.html" : url.pathname === "/stats" ? "/stats.html" : url.pathname;
    if (!PUBLIC.test(route)) { res.statusCode = 404; return res.end("not found"); }
    res.setHeader("Content-Type", TYPES[path.extname(route)] || "application/octet-stream");
    res.end(await readFile(path.join(root, route)));
  } catch (e) {
    if (e.code !== "ENOENT") console.error("dev server error:", e);
    res.statusCode = e.code === "ENOENT" ? 404 : 500;
    res.end(e.code === "ENOENT" ? "not found" : "error");
  }
}).listen(port, () => console.log(`dev server: http://localhost:${port}  (stats: /stats, key "devkey")`));
