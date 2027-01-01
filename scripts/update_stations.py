"""Build data/stations.js: where the five companies' fuel stations are in Georgia (OpenStreetMap, ODbL).

Run:  python scripts/update_stations.py        (stdlib only; ~10 s; the monthly workflow runs it)

Output: window.fuelStations = { generated, source, stations: [[lat, lon, "Wissol"], ...] }.
Only numbers and a fixed brand name are written, never a name or text copied from OpenStreetMap (same rule as the
price scrapers: free text from outside must not reach the page). The brand is guessed from the brand/operator/name
tags here and then thrown away.

Safety: if Overpass is down, returns nothing, or a brand loses more than 30 % of its stations against the previous
file (a broken query or a mass edit), the old file is kept and a ::warning:: is printed. The run only fails (red,
GitHub e-mail) when there is no usable file or the kept one is older than 70 days.
"""
import json
import math
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "stations.js"
OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]
QUERY = '[out:json][timeout:80];area["ISO3166-1"="GE"]->.a;(node["amenity"="fuel"](area.a);way["amenity"="fuel"](area.a););out center tags;'
BRANDS = {  # Latin names must be whole words ("Gulfstream" is not Gulf); Georgian/Russian names are inflected, so those match as substrings
    "Wissol": r"\bwissol\b|ვისოლ", "SOCAR": r"\bsocar\b|სოკარ", "Gulf": r"\bgulf\b|გალფ",
    "Lukoil": r"\blukoil\b|ლუკოილ|лукойл", "Rompetrol": r"\brompetrol\b|რომპეტრ",
}
LAT, LON = (41.0, 43.7), (39.9, 46.8)  # Georgia's bounding box: anything outside is a mapping error
DEDUPE_M = 30          # one station mapped as a point and as a building outline shows up twice
MAX_DROP = 0.30        # a brand may lose at most 30 % of its stations between two runs
STALE_DAYS = 70
UA = "georgia-fuel-prices station update (github.com/lukatcheishvili/fuel_prices)"


def classify(tags):
    """Brand from the tags. The first tag that names a brand decides (brand, then operator, then the name), so conflicting tags resolve the same way every run."""
    for key in ("brand", "operator", "name", "name:en"):
        text = str(tags.get(key, "")).lower()
        for brand, pat in BRANDS.items():
            if re.search(pat, text):
                return brand
    return None


def metres(a, b):
    dy = (a[0] - b[0]) * 111_320
    dx = (a[1] - b[1]) * 111_320 * math.cos(math.radians(a[0]))
    return math.hypot(dx, dy)


def build(elements):
    """Overpass elements -> sorted, deduplicated [[lat, lon, brand]] inside Georgia."""
    found = []
    for e in elements:
        brand = classify(e.get("tags") or {})
        pos = (e.get("lat"), e.get("lon")) if "lat" in e else ((e.get("center") or {}).get("lat"), (e.get("center") or {}).get("lon"))
        if not brand or not all(isinstance(v, (int, float)) for v in pos) or not (LAT[0] <= pos[0] <= LAT[1] and LON[0] <= pos[1] <= LON[1]):
            continue
        found.append([round(pos[0], 5), round(pos[1], 5), brand])
    kept = []
    for s in sorted(found, key=lambda s: (s[2], s[0], s[1])):
        if not any(k[2] == s[2] and metres(k, s) < DEDUPE_M for k in kept):
            kept.append(s)
    return kept


def counts(stations):
    out = {}
    for s in stations:
        out[s[2]] = out.get(s[2], 0) + 1
    return out


def load_previous():
    """(stations, generated date) of the current file, or ([], None)."""
    try:
        text = OUT.read_text(encoding="utf-8")
        data = json.loads(text[text.index("{"):text.rindex("}") + 1])
        return data["stations"], date.fromisoformat(data["generated"])
    except (OSError, ValueError, KeyError):
        return [], None


def check(new, old):
    """Problem text if `new` must not replace `old`, else None."""
    if not new:
        return "no stations found"
    cn, co = counts(new), counts(old)
    for brand in BRANDS:   # a first run (or an unreadable old file) must still contain every brand
        if not old and cn.get(brand, 0) == 0:
            return f"{brand} has no stations in the first result"
    for brand in BRANDS:
        if cn.get(brand, 0) == 0 and co.get(brand, 0) > 0:
            return f"{brand} has no stations any more (was {co[brand]})"
        if co.get(brand, 0) and cn.get(brand, 0) < co[brand] * (1 - MAX_DROP):
            return f"{brand} dropped from {co[brand]} to {cn.get(brand, 0)} stations"
    return None


def fetch_elements():
    last = None
    for url in OVERPASS:
        for attempt in range(1, 4):
            try:
                req = urllib.request.Request(url, data=urllib.parse.urlencode({"data": QUERY}).encode(), headers={"User-Agent": UA})
                with urllib.request.urlopen(req, timeout=120) as resp:
                    return json.load(resp)["elements"]
            except Exception as e:  # server busy, timeout, bad JSON: wait and retry, then try the mirror
                last = e
                print(f"retry {attempt}/3: {url} -> {e}")
                time.sleep(8 * attempt)
    raise RuntimeError(f"Overpass unreachable: {last}")


def write(stations):
    payload = {"generated": date.today().isoformat(), "source": "OpenStreetMap contributors (ODbL)", "stations": stations}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("// Generated by scripts/update_stations.py. Do not edit by hand.\n"
                   "// Fuel station positions: (c) OpenStreetMap contributors, ODbL. Numbers and brand names only.\n"
                   f"window.fuelStations = {json.dumps(payload, separators=(',', ':'))};\n", encoding="utf-8")


def main():
    old, generated = load_previous()
    age = (date.today() - generated).days if generated else None
    try:
        new = build(fetch_elements())
        problem = check(new, old)
    except Exception as e:
        new, problem = None, str(e)
    if problem:
        print(f"::warning::stations not updated ({problem}); keeping the file from {generated or 'nowhere'}")
        return 1 if not old or age is None or age > STALE_DAYS else 0
    write(new)
    print(f"Wrote {OUT.relative_to(ROOT)}: {len(new)} stations {counts(new)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
