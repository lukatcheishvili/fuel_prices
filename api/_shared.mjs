// Shared helpers for the visitor analytics endpoints (api/collect.mjs, api/stats.mjs).
// Pure functions where possible, so scripts/test_analytics.mjs can check them without Redis.
// A leading "_" keeps this file from becoming a public route.
import { createHash, timingSafeEqual } from "node:crypto";

// ---------- whitelists: the ONLY values the endpoint will ever store ----------
export const FUEL_KEYS = ["bestDiesel", "euroDiesel", "super", "premium", "petrol"];  // = FUEL_KEYS in app.js
export const TABS = ["dashboard", "electricity", "sources", "map", "settings"];
export const LANGS = ["en", "ka", "ru"];
export const DEVICES = ["phone", "tablet", "desktop"];
export const FEATURES = ["card_hero", "self_hero", "card_gap", "self_gap", "lang_change", "settings_change", "standalone"];
export const TIME_BUCKETS = ["lt10", "10_30", "30_60", "60_180", "gt180"];  // seconds on the page
export const LIVE_WINDOW_MS = 5 * 60e3;
export const RANGES = [7, 30, 90, 365];

const TBILISI_OFFSET_MS = 4 * 3600e3;  // Georgia is UTC+4 all year (no daylight saving)

/** Tbilisi calendar day ("2026-12-08"), hour (0-23) and "HH:MM" for a timestamp. */
export function tbilisi(ms) {
  const d = new Date(ms + TBILISI_OFFSET_MS);
  const iso = d.toISOString();
  return { day: iso.slice(0, 10), hour: d.getUTCHours(), hhmm: iso.slice(11, 16) };
}

export function timeBucket(seconds) {
  return seconds < 10 ? "lt10" : seconds < 30 ? "10_30" : seconds < 60 ? "30_60" : seconds < 180 ? "60_180" : "gt180";
}

// ---------- request checks ----------
const BOT_UA = /bot|crawl|spider|slurp|headless|puppeteer|playwright|lighthouse|phantom|selenium|curl|wget|python|httpclient|scrapy|axios|node-fetch|undici|go-http|java\//i;
export const isBot = ua => !ua || BOT_UA.test(ua);

const SITE_HOSTS = ["georgiafuel.ge", "www.georgiafuel.ge", "georgia-fuel-prices.vercel.app"];
/** Only our own pages may report visits. Previews and localhost are allowed outside production (their data is kept apart). */
export function allowedOrigin(origin, vercelEnv) {
  let host;
  try { host = new URL(origin).hostname; } catch { return false; }
  if (SITE_HOSTS.includes(host)) return true;
  return vercelEnv !== "production" && (host === "localhost" || host === "127.0.0.1" || host.endsWith(".vercel.app"));
}

/** Anonymous, per-day visitor ID: changes every day and can't be traced back to an IP. */
export function visitorId(salt, day, ip, ua) {
  return createHash("sha256").update(`${salt}|${day}|${ip}|${ua}`).digest("hex").slice(0, 16);
}

/** Constant-time check of the stats key. An unset key never matches (the endpoint stays closed). */
export function keyMatches(authorizationHeader, key) {
  if (!key || !authorizationHeader?.startsWith("Bearer ")) return false;
  const sha = s => createHash("sha256").update(s).digest();
  return timingSafeEqual(sha(authorizationHeader.slice(7)), sha(key));
}

// ---------- event validation ----------
const oneOf = (list, v) => (list.includes(v) ? v : null);
const refHost = v => (typeof v === "string" && /^[a-z0-9.-]{1,64}$/.test(v) ? v : "");

/** Turns the untrusted JSON body into a clean event, or null. Unknown fields are dropped, not stored. */
export function parseEvent(raw) {
  if (!raw || typeof raw !== "object") return null;
  switch (raw.t) {
    case "view": {
      const tab = oneOf(TABS, raw.tab);
      const dev = oneOf(DEVICES, raw.dev);
      const lang = oneOf(LANGS, raw.lang);
      if (!tab || !dev || !lang) return null;
      return { t: "view", tab, dev, lang, ref: refHost(raw.ref), nu: raw.nu === 1, sa: raw.sa === 1 };
    }
    case "tab": { const tab = oneOf(TABS, raw.tab); return tab ? { t: "tab", tab } : null; }
    case "fuel": { const fuel = oneOf(FUEL_KEYS, raw.fuel); return fuel ? { t: "fuel", fuel } : null; }
    case "feat": { const feat = oneOf(FEATURES, raw.feat); return feat ? { t: "feat", feat } : null; }
    case "beat": return { t: "beat" };
    case "end": {
      const n = Number.isInteger(raw.n) && raw.n >= 1 && raw.n <= 5 ? raw.n : 0;
      const s = Number.isFinite(raw.s) && raw.s >= 0 && raw.s <= 7200 ? raw.s : -1;
      return n || s >= 0 ? { t: "end", n, s } : null;
    }
    default: return null;
  }
}

/** Redis commands for one event. `ctx` = { prefix, now, vid, country }. */
export function eventCommands(ev, ctx) {
  const { prefix, now, vid, country } = ctx;
  const { day, hour, hhmm } = tbilisi(now);
  const hash = `${prefix}d:${day}`;
  const inc = field => ["HINCRBY", hash, field, 1];
  const seen = ["ZADD", `${prefix}live`, now, vid];  // "live now" = seen in the last 5 minutes
  switch (ev.t) {
    case "view": return [
      inc("pv"), inc(`tab:${ev.tab}`), inc(`ref:${ev.ref || "direct"}`), inc(`dev:${ev.dev}`), inc(`lang:${ev.lang}`),
      inc(`nr:${ev.nu ? "new" : "ret"}`), inc(`h:${String(hour).padStart(2, "0")}`),
      ...(country ? [inc(`cc:${country}`)] : []),
      ...(ev.sa ? [inc("feat:standalone")] : []),
      ["HINCRBY", `${prefix}m:${day}`, hhmm, 1],
      ["PFADD", `${prefix}uv:${day}`, vid],
      seen,
      ["ZREMRANGEBYSCORE", `${prefix}live`, "-inf", now - 3600e3],  // keeps the live set small
    ];
    case "tab": return [inc(`tab:${ev.tab}`), seen];
    case "fuel": return [inc(`fuel:${ev.fuel}`), seen];
    case "feat": return [inc(`feat:${ev.feat}`), seen];
    case "beat": return [seen];
    case "end": return [...(ev.n ? [inc(`depth:${ev.n}`)] : []), ...(ev.s >= 0 ? [inc(`t:${timeBucket(ev.s)}`)] : [])];
    default: return [];
  }
}

// ---------- Redis over its REST API (Upstash; plain fetch, no SDK) ----------
export function redisConfig(env = process.env) {
  return { url: env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL, token: env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN };
}

/** Runs commands in one round trip and returns their results. Throws on any error. */
export async function redis(commands, cfg = redisConfig(), fetchImpl = fetch) {
  if (!cfg.url || !cfg.token) throw new Error("Redis is not configured");
  const res = await fetchImpl(`${cfg.url}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Redis HTTP ${res.status}`);
  const out = await res.json();
  const bad = out.find(x => x.error);
  if (bad) throw new Error(`Redis: ${bad.error}`);
  return out.map(x => x.result);
}

// ---------- stats: read side ----------
const hashToObject = r => {
  if (!r) return {};
  if (!Array.isArray(r)) return r;  // some clients return an object already
  const o = {};
  for (let i = 0; i < r.length; i += 2) o[r[i]] = Number(r[i + 1]);
  return o;
};

/** The last `count` Tbilisi days, newest first. */
export function recentDays(now, count) {
  return Array.from({ length: count }, (_, i) => tbilisi(now - i * 86400e3).day);
}

/** Live count + views per minute for the last 30 minutes (cheap: 4 commands; polled every 15 s). */
export function liveCommands(prefix, now) {
  const byDay = new Map();
  for (let i = 29; i >= 0; i--) {
    const { day, hhmm } = tbilisi(now - i * 60e3);
    byDay.set(day, [...(byDay.get(day) || []), hhmm]);
  }
  const days = [...byDay];
  return {
    commands: [["ZCOUNT", `${prefix}live`, now - LIVE_WINDOW_MS, "+inf"], ...days.map(([day, f]) => ["HMGET", `${prefix}m:${day}`, ...f])],
    days,
  };
}
export function liveResult(results, days) {
  const minutes = days.flatMap(([, fields], i) => fields.map((t, j) => ({ t, n: Number(results[1 + i][j]) || 0 })));
  return { live: Number(results[0]) || 0, minutes };
}

/** Whole-period numbers: one hash + one HyperLogLog per day, plus the union of the HLLs. */
export function periodCommands(prefix, now, rangeDays) {
  const days = recentDays(now, rangeDays);
  return {
    days,
    commands: [
      ...days.flatMap(d => [["HGETALL", `${prefix}d:${d}`], ["PFCOUNT", `${prefix}uv:${d}`]]),
      ["PFCOUNT", ...days.map(d => `${prefix}uv:${d}`)],
    ],
  };
}
export function periodResult(results, days) {
  const lists = {};  // { tab: { dashboard: 12 }, ref: {...}, ... }
  const daily = days.map((day, i) => {
    const h = hashToObject(results[2 * i]);
    for (const [field, n] of Object.entries(h)) {
      const [group, ...rest] = field.split(":");
      if (rest.length) (lists[group] ||= {})[rest.join(":")] = (lists[group]?.[rest.join(":")] || 0) + n;
    }
    return { day, pv: h.pv || 0, uv: Number(results[2 * i + 1]) || 0 };
  });
  return { daily: daily.reverse(), views: daily.reduce((s, d) => s + d.pv, 0), visitors: Number(results[results.length - 1]) || 0, lists };
}
