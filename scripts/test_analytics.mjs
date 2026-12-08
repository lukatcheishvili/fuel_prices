// Run: node --test scripts/test_analytics.mjs   (not deployed: scripts/ is in .vercelignore)
import test from "node:test";
import assert from "node:assert/strict";
import {
  allowedOrigin, eventCommands, isBot, keyMatches, liveCommands, liveResult, parseEvent, periodCommands, periodResult,
  recentDays, redis, tbilisi, timeBucket, visitorId,
} from "../api/_shared.mjs";
import { createFakeRedis } from "./fake_redis.mjs";

const VIEW = { t: "view", tab: "dashboard", dev: "phone", lang: "ka", ref: "google.com", nu: 1, sa: 0 };

test("Tbilisi day and hour follow UTC+4, across midnight", () => {
  assert.deepEqual(tbilisi(Date.UTC(2026, 11, 8, 19, 59)), { day: "2026-12-08", hour: 23, hhmm: "23:59" });
  assert.deepEqual(tbilisi(Date.UTC(2026, 11, 8, 20, 0)), { day: "2026-12-09", hour: 0, hhmm: "00:00" });
});

test("recentDays is newest first and crosses month ends", () => {
  assert.deepEqual(recentDays(Date.UTC(2026, 11, 2, 12), 3), ["2026-12-02", "2026-12-01", "2026-11-30"]);
});

test("timeBucket boundaries", () => {
  assert.deepEqual([0, 9.9, 10, 29, 30, 59, 60, 179, 180, 7200].map(timeBucket),
    ["lt10", "lt10", "10_30", "10_30", "30_60", "30_60", "60_180", "60_180", "gt180", "gt180"]);
});

test("bots and empty user agents are dropped, browsers kept", () => {
  for (const ua of ["", "Googlebot/2.1", "curl/8.4", "python-requests/2.31", "HeadlessChrome/120", "Mozilla/5.0 (compatible; AhrefsBot/7.0)"])
    assert.equal(isBot(ua), true, ua);
  assert.equal(isBot("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1"), false);
});

test("origin: own site always, previews/localhost only outside production", () => {
  assert.equal(allowedOrigin("https://georgiafuel.ge", "production"), true);
  assert.equal(allowedOrigin("https://www.georgiafuel.ge", "production"), true);
  assert.equal(allowedOrigin("https://evil.example", "production"), false);
  assert.equal(allowedOrigin("https://georgiafuel.ge.evil.example", "production"), false);
  assert.equal(allowedOrigin("http://localhost:3000", "production"), false);
  assert.equal(allowedOrigin("http://localhost:3000", "development"), true);
  assert.equal(allowedOrigin("https://x-git-branch.vercel.app", "preview"), true);
  assert.equal(allowedOrigin(null, "development"), false);
  assert.equal(allowedOrigin("not a url", "development"), false);
});

test("visitor id: stable within a day, different across days, no raw IP in it", () => {
  const a = visitorId("salt", "2026-12-08", "1.2.3.4", "UA");
  assert.equal(a, visitorId("salt", "2026-12-08", "1.2.3.4", "UA"));
  assert.notEqual(a, visitorId("salt", "2026-12-09", "1.2.3.4", "UA"));
  assert.notEqual(a, visitorId("other", "2026-12-08", "1.2.3.4", "UA"));
  assert.match(a, /^[0-9a-f]{16}$/);
});

test("stats key: right one passes; wrong, short, missing, unset all fail", () => {
  assert.equal(keyMatches("Bearer s3cret", "s3cret"), true);
  assert.equal(keyMatches("Bearer s3cre", "s3cret"), false);
  assert.equal(keyMatches("Bearer s3cret-and-more", "s3cret"), false);
  assert.equal(keyMatches("s3cret", "s3cret"), false);
  assert.equal(keyMatches(null, "s3cret"), false);
  assert.equal(keyMatches("Bearer ", ""), false);
  assert.equal(keyMatches("Bearer x", undefined), false);
});

test("parseEvent accepts good events and strips everything else", () => {
  assert.deepEqual(parseEvent({ ...VIEW, evil: "<script>" }), { t: "view", tab: "dashboard", dev: "phone", lang: "ka", ref: "google.com", nu: true, sa: false });
  assert.deepEqual(parseEvent({ t: "fuel", fuel: "petrol" }), { t: "fuel", fuel: "petrol" });
  assert.deepEqual(parseEvent({ t: "end", n: 3, s: 42 }), { t: "end", n: 3, s: 42 });
  assert.deepEqual(parseEvent({ t: "beat" }), { t: "beat" });
});

test("parseEvent rejects bad values", () => {
  for (const bad of [null, "x", 5, {}, { t: "nope" }, { t: "tab", tab: "admin" }, { t: "fuel", fuel: "../x" },
    { t: "feat", feat: "<b>" }, { t: "view", tab: "dashboard", dev: "tv", lang: "en" }, { t: "view", tab: "dashboard", dev: "phone", lang: "xx" },
    { t: "end", n: 9, s: 99999 }, { t: "end", n: 2.5, s: -3 }, { t: "end" }])
    assert.equal(parseEvent(bad), null, JSON.stringify(bad));
  assert.equal(parseEvent({ ...VIEW, ref: "a b/<x>" }).ref, "");  // bad referrer host becomes "direct"
  assert.equal(parseEvent({ ...VIEW, ref: "x".repeat(65) }).ref, "");
});

test("a view writes every counter, in the right Tbilisi day and hour", () => {
  const now = Date.UTC(2026, 11, 8, 20, 30);  // 00:30 on 9 Dec in Tbilisi
  const cmds = eventCommands(parseEvent(VIEW), { prefix: "a:test:", now, vid: "abc", country: "GE" });
  const fields = cmds.filter(c => c[0] === "HINCRBY" && c[1] === "a:test:d:2026-12-09").map(c => c[2]);
  assert.deepEqual(fields.sort(), ["cc:GE", "dev:phone", "h:00", "lang:ka", "nr:new", "pv", "ref:google.com", "tab:dashboard"]);
  assert.ok(cmds.some(c => c[0] === "PFADD" && c[1] === "a:test:uv:2026-12-09" && c[2] === "abc"));
  assert.ok(cmds.some(c => c[0] === "HINCRBY" && c[1] === "a:test:m:2026-12-09" && c[2] === "00:30"));
  assert.ok(cmds.some(c => c[0] === "ZADD" && c[1] === "a:test:live"));
});

test("a direct visit has no referrer field value, and no country means no cc field", () => {
  const cmds = eventCommands(parseEvent({ ...VIEW, ref: "", nu: 0 }), { prefix: "p:", now: 1e12, vid: "v", country: "" });
  const f = cmds.filter(c => c[0] === "HINCRBY").map(c => c[2]);
  assert.ok(f.includes("ref:direct") && f.includes("nr:ret"));
  assert.ok(!f.some(x => x.startsWith("cc:")));
});

test("other events: end splits depth and time; beat only refreshes live", () => {
  const ctx = { prefix: "p:", now: Date.UTC(2026, 0, 1), vid: "v", country: "" };
  assert.deepEqual(eventCommands({ t: "end", n: 4, s: 75 }, ctx).map(c => c[2]), ["depth:4", "t:60_180"]);
  assert.deepEqual(eventCommands({ t: "end", n: 0, s: 5 }, ctx).map(c => c[2]), ["t:lt10"]);
  assert.deepEqual(eventCommands({ t: "beat" }, ctx).map(c => c[0]), ["ZADD"]);
});

// ---- write path -> fake Redis -> read path ----
function fakeRedis() {
  const { run } = createFakeRedis();
  const fetchImpl = async (_url, init) => ({ ok: true, json: async () => JSON.parse(init.body).map(c => ({ result: run(c) })) });
  return (commands) => redis(commands, { url: "http://x", token: "t" }, fetchImpl);
}

test("end to end: events in, live + period stats out", async () => {
  const send = fakeRedis();
  const now = Date.UTC(2026, 11, 8, 10, 0);
  const visit = (vid, extra = {}) => eventCommands(parseEvent({ ...VIEW, ...extra }), { prefix: "p:", now, vid, country: "GE" });
  await send(visit("a"));
  await send(visit("a"));                             // same visitor reloads: 2 views, 1 visitor
  await send(visit("b", { ref: "", lang: "en" }));
  await send(eventCommands({ t: "fuel", fuel: "super" }, { prefix: "p:", now, vid: "b", country: "" }));
  await send(eventCommands({ t: "end", n: 5, s: 200 }, { prefix: "p:", now, vid: "b", country: "" }));

  const live = liveCommands("p:", now);
  assert.deepEqual(liveResult(await send(live.commands), live.days).live, 2);
  assert.equal(liveResult(await send(live.commands), live.days).minutes.at(-1).n, 3);  // 3 views this minute

  const period = periodCommands("p:", now, 7);
  const r = periodResult(await send(period.commands), period.days);
  assert.equal(r.views, 3);
  assert.equal(r.visitors, 2);
  assert.deepEqual(r.daily.at(-1), { day: "2026-12-08", pv: 3, uv: 2 });  // oldest first, today last
  assert.equal(r.daily.length, 7);
  assert.deepEqual(r.lists.lang, { ka: 2, en: 1 });
  assert.deepEqual(r.lists.ref, { "google.com": 2, direct: 1 });
  assert.equal(r.lists.fuel.super, 1);
  assert.equal(r.lists.depth["5"], 1);
  assert.equal(r.lists.t.gt180, 1);
});

test("live window: 30 minute series crosses midnight and has 30 entries", () => {
  const live = liveCommands("p:", Date.UTC(2026, 11, 8, 20, 10));  // 00:10 in Tbilisi
  assert.equal(live.days.length, 2);
  const results = [0, ...live.days.map(([, f]) => f.map(() => null))];
  const r = liveResult(results, live.days);
  assert.equal(r.minutes.length, 30);
  assert.equal(r.minutes.at(-1).t, "00:10");
  assert.equal(r.minutes[0].t, "23:41");
});

test("redis(): HTTP and command errors throw", async () => {
  await assert.rejects(redis([["PING"]], { url: "", token: "" }), /not configured/);
  await assert.rejects(redis([["PING"]], { url: "http://x", token: "t" }, async () => ({ ok: false, status: 500 })), /HTTP 500/);
  await assert.rejects(redis([["X"]], { url: "http://x", token: "t" }, async () => ({ ok: true, json: async () => [{ error: "ERR bad" }] })), /ERR bad/);
});
