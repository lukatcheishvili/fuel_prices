// POST /api/collect: records one anonymous visit event. Always answers 204, so it tells a caller nothing.
import { allowedOrigin, eventCommands, isBot, parseEvent, redis, visitorId, tbilisi } from "./_shared.mjs";

const done = () => new Response(null, { status: 204 });

export async function POST(request) {
  try {
    const env = process.env.VERCEL_ENV || "development";
    const h = request.headers;
    const ua = h.get("user-agent") || "";
    const site = h.get("sec-fetch-site");
    if (!allowedOrigin(h.get("origin"), env) || (site && site !== "same-origin") || isBot(ua)) return done();

    const text = await request.text();
    if (text.length > 1024) return done();
    const ev = parseEvent(JSON.parse(text));
    if (!ev || !process.env.VISITOR_SALT) return done();

    const now = Date.now();
    const ip = (h.get("x-forwarded-for") || "").split(",")[0].trim() || h.get("x-real-ip") || "";
    const country = /^[A-Z]{2}$/.test(h.get("x-vercel-ip-country") || "") ? h.get("x-vercel-ip-country") : "";
    const ctx = { prefix: `a:${env}:`, now, country, vid: visitorId(process.env.VISITOR_SALT, tbilisi(now).day, ip, ua) };
    await redis(eventCommands(ev, ctx));
  } catch (e) {
    console.error("collect failed:", e.message);  // never an error to the visitor
  }
  return done();
}
