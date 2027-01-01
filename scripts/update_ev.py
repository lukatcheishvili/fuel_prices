"""Build data/ev.js: every EV charging station in Georgia and the charging networks' published prices per kWh.

Run:  python scripts/update_ev.py      (stdlib only, ~1 min; the daily workflow update-ev.yml runs it)

Stations: OpenStreetMap (ODbL) plus the networks' own public pages (EV Power station pages, martEV store locator,
E-Space map, SOCAR branch API; each allows automated reading in robots.txt, checked 2027-01-01).
Prices:   only what a network publishes itself: EV Power (per station), martEV (savings calculator), Electrify Georgia
          and Charger Plus (tariff pages). Nothing is guessed; the others publish prices only in their apps.

Only numbers and fixed strings are written (same rule as the fuel scrapers): operator names come from OPERATORS,
connector names from CONNECTORS, never text copied from a site or from OpenStreetMap.

Safety: each source is read on its own. One that fails, or returns 40 % fewer stations than its best run, keeps its
previous stations/price and prints a ::warning::. The run is red (GitHub e-mail) only when a price or a station source
has not been readable for PRICE_STALE_DAYS, or there is no usable data at all.
"""
import json
import math
import re
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "ev.js"
TBILISI = timezone(timedelta(hours=4))
UA = "fuel-price-reader/1.0 (reads public charging data once a day)"
OPERATORS = ["EV Power", "martEV", "Electrify Georgia", "Charger Plus", "E-Space", "MOVEO", "EcoCars", "Solar Station", "ElectroUA", "Da-tene", "Other"]
PRICED = ["EV Power", "martEV", "Electrify Georgia", "Charger Plus"]  # networks whose own pages state a price
CONNECTORS = ["CCS2", "GB/T", "CHAdeMO", "Type 2", "Tesla"]
PRICE_MIN, PRICE_MAX = 0.2, 2.5   # GEL per kWh
MAX_JUMP = 0.5                    # a price moving more than 50 % in a day is a parsing error, not a price change
MAX_DROP = 0.4
PRICE_FIELDS = ("ac", "dc", "sub", "dcMax")
PRICE_STALE_DAYS = 14
RETRY_PAUSE = 8
LAT, LON = (41.0, 43.7), (39.9, 46.8)
RULES = [(r"mart\s*-?ev|^joint$", "martEV"), (r"ev\s*power|ივი\s*ფაუერ|^ec power$", "EV Power"), (r"electrify|ელექტრიფაი", "Electrify Georgia"),
         (r"charger\s*plus|^c\+$|cplus", "Charger Plus"), (r"moveo", "MOVEO"), (r"eco\s*cars", "EcoCars"), (r"solar\s*station", "Solar Station"),
         (r"electro\s*ua|electrogeorgia", "ElectroUA"), (r"da-?\s*tene|და-ტენე", "Da-tene"), (r"e-?\s*space|ი-სპეის", "E-Space")]


def get(url, data=None, tries=3, timeout=45):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, "Accept": "text/html,application/json,*/*", "Accept-Language": "en,ka;q=0.8"})
    for i in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as e:
            if i == tries - 1:
                raise
            print(f"retry {i + 1}/{tries - 1}: {url} -> {e}")
            time.sleep(6 * (i + 1))


def page_text(html):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", re.sub(r"(?s)<(script|style)\b.*?</\1>", " ", html)))


def num(v):
    try:
        f = float(str(v).strip().replace(",", "."))
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def price(v):
    p = num(v)
    return round(p, 2) if p is not None and PRICE_MIN <= p <= PRICE_MAX else None


def power(v):
    k = num(v)
    return round(k) if k is not None and 3 <= k <= 1000 else None


def connectors(labels):
    norm = {"ccs": "CCS2", "ccs2": "CCS2", "gb/t": "GB/T", "gbt": "GB/T", "chademo": "CHAdeMO", "type2": "Type 2", "type 2": "Type 2", "tesla": "Tesla", "nacs": "Tesla"}
    found = {norm.get(str(x).strip().lower()) for x in labels}
    return [c for c in CONNECTORS if c in found]


def station(lat, lon, op, src, kw=None, conns=(), cost=None):
    lat, lon = num(lat), num(lon)
    if lat is None or lon is None or not (LAT[0] <= lat <= LAT[1] and LON[0] <= lon <= LON[1]):
        return None
    return [round(lat, 5), round(lon, 5), op if op in OPERATORS else "Other", power(kw), connectors(conns), price(cost), src]


# ---------- station sources ----------
def parse_evpower(html):
    m = re.search(r'"latitude":\s*"?([\d.]+)"?\s*,\s*"longitude":\s*"?([\d.]+)', html)
    if not m:
        return None
    t = page_text(html)
    kw = re.search(r"Power\s+(\d+(?:\.\d+)?)\s*kW", t)
    con = re.search(r"Connectors\s+([A-Za-z0-9 ·/]+?)\s+Rate", t)
    rate = re.search(r"Rate\s+(\d+(?:\.\d+)?)\s*₾\s*/\s*kWh", t)
    return station(m.group(1), m.group(2), "EV Power", "evpower", kw and kw.group(1), con.group(1).split("·") if con else [], rate and rate.group(1))


def src_evpower():
    home = get("https://www.evpower.ge/en")
    ids = sorted(set(re.findall(r'href="(?:/en)?/stations/(\d+)"', home)), key=int)[:300]
    if not ids:
        raise ValueError("no station links on evpower.ge")
    with ThreadPoolExecutor(2) as ex:   # polite: two page reads at a time
        rows = list(ex.map(lambda i: parse_evpower(get(f"https://www.evpower.ge/en/stations/{i}")), ids))
    return [r for r in rows if r]


def src_martev():
    page = get("https://martev.io/locations/", timeout=90)
    n = re.search(r'"nonce":"([a-f0-9]+)","default_lang"', page)
    if not n:
        raise ValueError("store locator not found on martev.io")
    raw = get(f"https://martev.io/wp-admin/admin-ajax.php?action=asl_load_stores&nonce={n.group(1)}&load_all=1&layout=1", timeout=90)
    return [r for r in (station(s.get("lat"), s.get("lng"), "martEV", "martev") for s in json.loads(raw)) if r]


def src_espace():
    html = get("https://e-space.ge/en/map")
    i = html.index("var data = ") + len("var data = ")
    data, _ = json.JSONDecoder().raw_decode(html[i:])
    return [r for r in (station(d.get("mlocation"), d.get("mlocatioy"), "E-Space", "espace") for d in data) if r]


def src_socar():
    raw = json.loads(get("https://sgp.ge/sgp-backend/api/integration/info/get-branches-full-info"))
    out = []
    for b in raw["GetBranches"]["Results"]:
        services = [s.get("ServiceNameEng") for s in b.get("Services", [])]
        if "Charger" in services or "Fast Charger" in services:   # SOCAR's chargers are run by E-Space
            r = station(str(b.get("Latitude", "")).strip(), str(b.get("Longitude", "")).strip(), "E-Space", "socar")   # the API names no connector type
            if r:
                out.append(r)
    return out


def osm_operator(tags):
    for keys in (("operator", "operator:en"), ("brand", "brand:en"), ("network",), ("name", "name:en")):
        for key in keys:
            text = str(tags.get(key, "")).lower()
            for pat, name in RULES:
                if text and re.search(pat, text):
                    return name
    return "Other"


def parse_osm(elements):
    sockets = [("type2_combo", "CCS2"), ("gb_dc", "GB/T"), ("chademo", "CHAdeMO"), ("type2", "Type 2"), ("type2_cable", "Type 2"), ("nacs", "Tesla"), ("tesla_supercharger", "Tesla")]
    out = []
    for e in elements:
        t = e.get("tags") or {}
        pos = e if "lat" in e else e.get("center") or {}
        conns, powers = [], []
        for key, label in sockets:
            if str(t.get(f"socket:{key}", "0")) not in ("0", "no"):
                conns.append(label)
                powers.append(t.get(f"socket:{key}:output"))
        powers += [t.get("charging_station:output"), t.get("maxpower")]
        kws = [power(re.sub(r"(?i)\s*kw.*", "", str(p))) for p in powers if p]
        r = station(pos.get("lat"), pos.get("lon"), osm_operator(t), "osm", max([k for k in kws if k], default=None), conns)
        if r:
            out.append(r)
    return out


def src_osm():
    q = '[out:json][timeout:90];area["ISO3166-1"="GE"]->.a;nwr["amenity"="charging_station"](area.a);out center tags;'
    body = urllib.parse.urlencode({"data": q}).encode()
    last = None
    for url in ("https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"):
        try:
            return parse_osm(json.loads(get(url, body, timeout=120))["elements"])
        except Exception as e:
            last = e
    raise RuntimeError(f"Overpass unreachable: {last}")


# ---------- price sources (each returns {"ac", "dc", "sub"}; None = the network states no such price) ----------
def parse_martev_price(html):
    ac = re.search(r"\bac:\s*parseFloat\('([\d.]+)'\)", html)
    dc = re.search(r"\bdc:\s*parseFloat\('([\d.]+)'\)", html)
    return {"ac": price(ac and ac.group(1)), "dc": price(dc and dc.group(1)), "sub": None}


def parse_electrify_price(html):
    """Tariff blocks: "... 22 kW- ... 0.44₾ kWH დან" (from). Up to 22 kW is AC, above is DC; the lowest of each."""
    pairs = re.findall(r"(\d+)\s*kW(?:(?!\d+\s*kW).){0,200}?(\d+\.\d+)\s*₾\s*kWH", page_text(html), re.I)
    ac = [price(p) for k, p in pairs if int(k) <= 22 and price(p)]
    dc = [price(p) for k, p in pairs if int(k) > 22 and price(p)]
    return {"ac": min(ac, default=None), "dc": min(dc, default=None), "sub": None}


def parse_cplus_price(html):
    m = re.search(r"(\d+\.\d+)\s*₾\s*/\s*kWh instead of (\d+\.\d+)\s*₾", page_text(html))
    return {"ac": None, "dc": price(m and m.group(2)), "sub": price(m and m.group(1))}


PRICE_SOURCES = {
    "martEV": lambda: parse_martev_price(get("https://martev.io/calculator/", timeout=90)),
    "Electrify Georgia": lambda: parse_electrify_price(get("https://www.electrify.ge/datenva")),
    "Charger Plus": lambda: parse_cplus_price(get("https://www.cplus.ge/eng")),
}
STATION_SOURCES = {"evpower": src_evpower, "martev": src_martev, "espace": src_espace, "socar": src_socar, "osm": src_osm}


# ---------- combining ----------
def metres(a, b):
    return math.hypot((a[0] - b[0]) * 111_320, (a[1] - b[1]) * 111_320 * math.cos(math.radians(a[0])))


def merge(by_source):
    """One row per station. A network's own list wins over OpenStreetMap: where we have the full list of a network
    (EV Power, martEV) its OSM points are left out (mappers place them differently and they would count twice)."""
    own = {"evpower": "EV Power", "martev": "martEV"}
    complete = {op for src, op in own.items() if by_source.get(src)}
    kept = []
    for src in ("evpower", "martev", "espace", "socar", "osm"):
        for s in by_source.get(src, []):
            if src == "osm" and s[2] in complete:
                continue
            radius = 80 if s[2] == "E-Space" else 30
            twin = next((k for k in kept if k[2] == s[2] and metres(k, s) < radius), None)
            if not twin:
                kept.append(list(s))
                continue
            twin[3] = max([v for v in (twin[3], s[3]) if v], default=None)
            twin[4] = [c for c in CONNECTORS if c in twin[4] or c in s[4]]
            twin[5] = twin[5] if twin[5] is not None else s[5]
    known = [k for k in kept if k[2] != "Other"]  # an untagged OSM point on a known station is the same charger
    kept = [k for k in kept if k[2] != "Other" or not any(metres(k, o) < 80 for o in known)]
    return sorted(kept, key=lambda s: (OPERATORS.index(s[2]), s[0], s[1]))


def load_previous():
    try:
        text = OUT.read_text(encoding="utf-8")
        return json.loads(text[text.index("{"):text.rindex("}") + 1])
    except (OSError, ValueError):
        return {}


def accept_price(new, old):
    """The new value if plausible against the old one, else the old one."""
    if new is None:
        return old
    if old is not None and abs(new - old) / old > MAX_JUMP:
        return old
    return new


def keep_station_prices(rows, old_rows, network):
    """EV Power states a price per station. A missing or implausible one keeps that position's previous price.
    Returns the prices really read now; raises when they are under half of what there was (the pages changed)."""
    before = {(r[0], r[1]): r[5] for r in old_rows}
    low, high = network.get("dc"), network.get("dcMax")
    fresh = []
    for r in rows:
        was, new = before.get((r[0], r[1])), r[5]
        ref = was
        if ref is None and new is not None and low and high:   # a new station: judged against the network's range
            ref = min(max(new, low), high)
        if new is not None and accept_price(new, ref) == new:
            fresh.append(new)
        else:
            if new is not None:
                print(f"::warning::EV Power station price {new} is implausible against {ref}")
            r[5] = was
    had = sum(v is not None for v in before.values())
    if len(fresh) < had / 2:
        raise ValueError(f"only {len(fresh)} station prices read, had {had}")
    return set(fresh)


def main():
    now = datetime.now(TBILISI)
    today = now.date().isoformat()
    prev = load_previous()
    prev_rows = prev.get("stations", [])

    by_source, failed, fresh = {}, [], set()
    sources, silent = dict(prev.get("sources", {})), []
    for name, read in STATION_SOURCES.items():
        old = [r for r in prev_rows if r[6] == name]
        # shortcut: a real closure of over 40 % of a network stays rejected until its "peak" is lowered by hand in ev.js
        rec = sources.get(name) or {"ok": today, "peak": len(old)}   # no record yet: its clock starts today
        try:
            rows = read()
            if len(rows) < rec["peak"] * (1 - MAX_DROP):
                raise ValueError(f"only {len(rows)} stations, had up to {rec['peak']}")
            if name == "evpower":
                fresh = keep_station_prices(rows, old, prev.get("prices", {}).get("EV Power", {}))
            by_source[name] = rows
            rec = {"ok": today, "peak": max(rec["peak"], len(rows))}
            print(f"OK   {name}: {len(rows)} stations")
        except Exception as e:
            by_source[name] = old
            failed.append(name)
            print(f"::warning::EV stations from {name} not read ({e}); kept {len(old)} from before")
        sources[name] = rec
        if (now.date() - date.fromisoformat(rec["ok"])).days > PRICE_STALE_DAYS:
            silent.append(name)
    stations = merge(by_source)
    if not stations:
        print("::error::no EV station data at all")
        return 1

    prices, stale = dict(prev.get("prices", {})), []
    readers = dict(PRICE_SOURCES)
    station_prices = sorted(s[5] for s in stations if s[2] == "EV Power" and s[5] is not None)
    if "evpower" not in failed and station_prices:
        low, high = station_prices[0], station_prices[-1]   # an end held only by carried-over prices was not read
        readers["EV Power"] = lambda: {"ac": None, "dc": low if low in fresh else None, "dcMax": high if high in fresh else None, "sub": None}
    for op in PRICED:
        old = prices.get(op, {})
        try:
            if op not in readers:
                raise ValueError("station pages not read")
            new = readers[op]()
            if new.get("ac") is None and new.get("dc") is None:   # these sites sometimes send half a page: read once more
                time.sleep(RETRY_PAUSE)
                new = readers[op]()
            if new.get("ac") is None and new.get("dc") is None:
                raise ValueError("no price found on the page")
            entry = {k: accept_price(new.get(k), old.get(k)) for k in PRICE_FIELDS}
            bad = [k for k in PRICE_FIELDS if entry[k] != new.get(k)]   # a known price that vanished or was rejected
            entry["checked"] = old.get("checked", today) if bad else today
            for k in bad:
                print(f"::warning::{op} {k} price " + ("not found" if new.get(k) is None else f"{new[k]} is implausible") + f"; kept {old[k]}")
            prices[op] = entry
            print(f"OK   {op} price: ac={entry['ac']} dc={entry['dc']} sub={entry['sub']}")
        except Exception as e:
            print(f"::warning::{op} price not read ({e}); " + (f"showing the one from {old.get('checked')}" if old else "no earlier price"))
        checked = prices.get(op, {}).get("checked")
        if not checked or (now.date() - date.fromisoformat(checked)).days > PRICE_STALE_DAYS:
            stale.append(op)

    history = list(prev.get("history", []))   # a row whenever a network's price changes, for a later chart
    for op, p in prices.items():
        last = next((h for h in reversed(history) if h[1] == op), None)
        if not last or last[2:] != [p.get("ac"), p.get("dc")]:
            history.append([today, op, p.get("ac"), p.get("dc")])

    payload = {"generated": now.isoformat(timespec="minutes"), "prices": prices, "stations": stations, "history": history[-2000:], "sources": sources}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("// Generated by scripts/update_ev.py. Do not edit by hand. Station data (c) OpenStreetMap contributors (ODbL)\n"
                   "// and the charging networks' public pages. Rows: [lat, lon, operator, maxKw, connectors, GEL/kWh, source].\n"
                   f"window.evData = {json.dumps(payload, ensure_ascii=False, separators=(',', ':'))};\n", encoding="utf-8")
    counts = {op: sum(1 for s in stations if s[2] == op) for op in OPERATORS}
    print(f"Wrote {OUT.relative_to(ROOT) if OUT.is_relative_to(ROOT) else OUT}: {len(stations)} stations {dict((k, v) for k, v in counts.items() if v)}")
    if stale:
        print(f"::error::price not readable for over {PRICE_STALE_DAYS} days: {', '.join(stale)}")
    if silent:
        print(f"::error::stations not readable for over {PRICE_STALE_DAYS} days: {', '.join(silent)}")
    return 1 if stale or silent else 0


if __name__ == "__main__":
    sys.exit(main())
