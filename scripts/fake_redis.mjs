// In-memory stand-in for the few Redis commands the analytics code uses. For tests and scripts/dev_server.mjs only.
export function createFakeRedis() {
  const hashes = {}, hll = {}, live = {};
  function run([cmd, key, ...a]) {
    switch (cmd) {
      case "HINCRBY": (hashes[key] ||= {})[a[0]] = (hashes[key][a[0]] || 0) + a[1]; return 1;
      case "PFADD": (hll[key] ||= new Set()).add(a[0]); return 1;
      case "PFCOUNT": return new Set([key, ...a].flatMap(k => [...(hll[k] || [])])).size;
      case "ZADD": (live[key] ||= {})[a[1]] = a[0]; return 1;
      case "ZREMRANGEBYSCORE": for (const [m, s] of Object.entries(live[key] || {})) if (s <= a[1]) delete live[key][m]; return 0;
      case "ZCOUNT": return Object.values(live[key] || {}).filter(s => s >= a[0]).length;
      case "HMGET": return a.map(f => (hashes[key]?.[f] != null ? String(hashes[key][f]) : null));
      case "HGETALL": return Object.entries(hashes[key] || {}).flatMap(([k, v]) => [k, String(v)]);
      default: throw new Error(`fake redis: unexpected command ${cmd}`);
    }
  }
  return { run, dump: () => ({ hashes, hll: Object.fromEntries(Object.entries(hll).map(([k, v]) => [k, v.size])), live }) };
}
