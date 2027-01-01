"""Checks for scripts/update_stations.py (offline: no network). Run: python scripts/test_update_stations.py"""
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import update_stations as u

ok = 0


def check(name, cond):
    global ok
    assert cond, "FAILED: " + name
    ok += 1


node = lambda lat, lon, **tags: {"type": "node", "lat": lat, "lon": lon, "tags": tags}
way = lambda lat, lon, **tags: {"type": "way", "center": {"lat": lat, "lon": lon}, "tags": tags}

# brand detection: brand tag, operator tag, Georgian and Russian spelling, unrelated station
check("brand tag", u.classify({"brand": "Gulf"}) == "Gulf")
check("operator tag", u.classify({"operator": "SOCAR Georgia Petroleum"}) == "SOCAR")
check("georgian name", u.classify({"name": "ვისოლი"}) == "Wissol")
check("russian name", u.classify({"name": "Лукойл"}) == "Lukoil")
check("other brand ignored", u.classify({"brand": "Go", "name": "Go"}) is None)
check("no tags", u.classify({}) is None)
check("Latin names match whole words only", u.classify({"name": "Gulfstream Diner"}) is None and u.classify({"name": "Gulf Georgia #12"}) == "Gulf")
check("brand tag wins over a conflicting name", u.classify({"brand": "Wissol", "name": "SOCAR"}) == "Wissol")
check("operator wins over the name", u.classify({"operator": "Lukoil Georgia", "name": "Rompetrol"}) == "Lukoil")
check("hyphenated Latin name", u.classify({"name": "WISSOL-Super"}) == "Wissol")

# build: way centres, bbox, dedupe within 30 m (same brand only), no text copied
els = [node(41.72, 44.79, brand="Wissol"), way(41.72001, 44.79001, brand="Wissol", name="<script>x</script>"),   # same station twice
       node(41.72001, 44.79001, brand="Gulf"),                                                                # other brand, same spot: kept
       node(10.0, 44.79, brand="Gulf"),                                                                       # outside Georgia
       node(41.8, 44.8, name="nothing relevant"), {"type": "node", "tags": {"brand": "Lukoil"}}]              # unbranded; no position
s = u.build(els)
check("dedupe keeps one per brand", [x[2] for x in s].count("Wissol") == 1 and [x[2] for x in s].count("Gulf") == 1)
check("outside bbox dropped", len(s) == 2)
check("rows are [lat, lon, brand] only", all(len(x) == 3 and isinstance(x[0], float) for x in s))
check("deterministic order", u.build(list(reversed(els))) == s)

# validation against the previous file
old = [[41.0 + i / 100, 44.0, "Wissol"] for i in range(10)] + [[42.0 + i / 100, 44.0, "Gulf"] for i in range(10)]
check("same data passes", u.check(old, old) is None)
full = [[41.0 + i / 100, 44.0, b] for b in u.BRANDS for i in range(3)]
check("first run with every brand passes", u.check(full, []) is None)
check("first run missing a brand is rejected", "Rompetrol" in (u.check([x for x in full if x[2] != "Rompetrol"], []) or ""))
check("empty rejected", u.check([], old) is not None)
check("brand vanished rejected", "Gulf" in u.check([x for x in old if x[2] == "Wissol"], old))
check("brand dropped >30% rejected", u.check(old[:10] + old[10:16], old) is not None)
check("drop of 30% or less ok", u.check(old[:10] + old[10:17], old) is None)
check("growth ok", u.check(old + [[43.0, 44.0, "Wissol"]], old) is None)

# file round trip + failure keeps the old file
with tempfile.TemporaryDirectory() as d:
    u.OUT = Path(d) / "stations.js"
    u.write(s)
    back, gen = u.load_previous()
    check("round trip", back == s and gen is not None)
    u.fetch_elements = lambda: (_ for _ in ()).throw(RuntimeError("Overpass unreachable"))
    before = u.OUT.read_text(encoding="utf-8")
    check("failure with a fresh file is not an error", u.main() == 0 and u.OUT.read_text(encoding="utf-8") == before)
    u.OUT.unlink()
    check("failure with no file is an error", u.main() == 1)

print(f"OK: {ok} checks passed")
