// GET /api/stats: the numbers behind /stats. Needs "Authorization: Bearer <STATS_KEY>".
//   ?live=1      live visitors + views per minute (2-3 Redis commands, polled every 30 s while the page is in use)
//   ?days=7|30|90|365   totals, daily trend and top lists for the period
import { RANGES, keyMatches, liveCommands, liveResult, periodCommands, periodResult, redis } from "./_shared.mjs";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
});

export async function GET(request) {
  if (!keyMatches(request.headers.get("authorization"), process.env.STATS_KEY)) return json({ error: "unauthorized" }, 401);
  try {
    const prefix = `a:${process.env.VERCEL_ENV || "development"}:`;
    const url = new URL(request.url);
    const now = Date.now();
    if (url.searchParams.get("live")) {
      const { commands, days } = liveCommands(prefix, now);
      return json(liveResult(await redis(commands), days));
    }
    const range = Number(url.searchParams.get("days"));
    if (!RANGES.includes(range)) return json({ error: "days must be one of " + RANGES.join(", ") }, 400);
    const { commands, days } = periodCommands(prefix, now, range);
    return json({ range, ...periodResult(await redis(commands), days) });
  } catch (e) {
    console.error("stats failed:", e.message);
    return json({ error: "stats unavailable" }, 502);
  }
}
