"""Offline checks for scripts/update_ev.py. Run: python scripts/test_update_ev.py"""
import contextlib
import io
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import update_ev as u

ok = 0


def check(name, cond):
    global ok
    assert cond, "FAILED: " + name
    ok += 1


# parsers, on the page shapes seen on 2027-01-01
page = ('<script type="application/ld+json">{"geo":{"latitude":"41.67","longitude":"44.88"}}</script>'
        '<p>Power <b>47 kW</b></p><p>Connectors CCS2 · GB/T</p><p>Rate <b>0.76 ₾/kWh</b></p>')
check("evpower station", u.parse_evpower(page) == [41.67, 44.88, "EV Power", 47, ["CCS2", "GB/T"], 0.76, "evpower"])
check("evpower page without position", u.parse_evpower("<p>Power 47 kW</p>") is None)
check("martev price", u.parse_martev_price("ac: parseFloat('0.65'),\n dc: parseFloat('0.80'),") == {"ac": 0.65, "dc": 0.8, "sub": None})
el = "<div>22 kW- text 0.44₾ kWH დან *</div><div>DC 80 kW - text 0.50₾ kWH დან</div><div>160 kW - text 0.60₾ kWH</div>"
check("electrify price: lowest AC and DC", u.parse_electrify_price(el) == {"ac": 0.44, "dc": 0.5, "sub": None})
check("charger plus price", u.parse_cplus_price("<p>Price 0.59 ₾/kWh instead of 0.85 ₾</p>") == {"ac": None, "dc": 0.85, "sub": 0.59})
check("no price found", u.parse_cplus_price("<p>nothing</p>") == {"ac": None, "dc": None, "sub": None})

# only plausible numbers and fixed strings get through
check("price bounds", u.price("0.05") is None and u.price("12") is None and u.price("0,80") == 0.8 and u.price("nan") is None)
check("power bounds", u.power("2000") is None and u.power("120") == 120)
check("connector whitelist", u.connectors(["ccs2", "<script>", "GB/T", "Type2"]) == ["CCS2", "GB/T", "Type 2"])
check("unknown operator becomes Other", u.station(41.7, 44.8, "<b>x</b>", "osm")[2] == "Other")
check("outside Georgia dropped", u.station(10, 44.8, "martEV", "osm") is None and u.station("x", 44.8, "martEV", "osm") is None)
osm = u.parse_osm([{"lat": 41.7, "lon": 44.8, "tags": {"operator": "E-Space", "socket:type2": "2", "socket:type2:output": "22 kW", "name": "<img>"}},
                   {"center": {"lat": 41.8, "lon": 44.8}, "tags": {}}, {"tags": {}}])
check("osm rows", osm == [[41.7, 44.8, "E-Space", 22, ["Type 2"], None, "osm"], [41.8, 44.8, "Other", None, [], None, "osm"]])
check("host brand is not the operator", u.osm_operator({"brand": "SOCAR", "name": "E-Space charger"}) == "E-Space")

# merge
a = u.station(41.7, 44.8, "martEV", "martev")
b = u.station(41.70300, 44.8, "martEV", "osm")          # 330 m away: a mapper's version of the same network
c = u.station(41.70001, 44.80001, "Other", "osm")        # untagged point on a known station
d = u.station(41.9, 44.8, "E-Space", "espace")
e = u.station(41.90040, 44.8, "E-Space", "osm", 50, ["CCS2"])   # 45 m: same E-Space site, fills power/connectors
m = u.merge({"martev": [a], "espace": [d], "osm": [b, c, e]})
check("own list replaces OSM for that network", sum(1 for s in m if s[2] == "martEV") == 1)
check("untagged twin dropped", not any(s[2] == "Other" for s in m))
check("E-Space twins merged", [s for s in m if s[2] == "E-Space"] == [[41.9, 44.8, "E-Space", 50, ["CCS2"], None, "espace"]])
check("without the own list OSM is used", any(s[2] == "martEV" for s in u.merge({"osm": [b]})))

# price jumps
check("price accept", u.accept_price(0.8, 0.76) == 0.8 and u.accept_price(2.0, 0.8) == 0.8 and u.accept_price(None, 0.8) == 0.8 and u.accept_price(0.5, None) == 0.5)

# review findings (each reproduced on the earlier script)
u.get = lambda *a, **k: '{"GetBranches":{"Results":[{"Latitude":"41.7","Longitude":"44.8","Services":[{"ServiceNameEng":"Fast Charger"}]}]}}'
check("SOCAR connector types are not assumed", u.src_socar()[0][4] == [])
esp = u.station(41.7, 44.8, "E-Space", "espace")
check("untagged point 55 m from a named station dropped", len(u.merge({"espace": [esp], "osm": [u.station(41.7005, 44.8, "Other", "osm")]})) == 1)


def run():
    with contextlib.redirect_stdout(io.StringIO()) as log:
        code = u.main()
    return code, log.getvalue(), u.load_previous()


def seed(**data):
    u.OUT.write_text(f"window.evData = {json.dumps(data)};", encoding="utf-8")


def broken():
    raise OSError("403")


with tempfile.TemporaryDirectory() as tmp:
    u.OUT, u.RETRY_PAUSE = Path(tmp) / "ev.js", 0
    today = u.datetime.now(u.TBILISI).date().isoformat()
    mart = lambda n: [u.station(41.5 + i / 100, 44.8, "martEV", "martev") for i in range(n)]
    known = {"ac": 0.65, "dc": 0.8, "sub": None, "dcMax": None, "checked": "2020-01-01"}
    u.PRICED, u.STATION_SOURCES = ["martEV"], {"martev": lambda: mart(5)}
    for what, page in (("rejected", {"ac": 0.65, "dc": 2.0}), ("vanished", {"ac": None, "dc": 0.8})):
        u.PRICE_SOURCES = {"martEV": lambda: dict(page, sub=None)}
        seed(prices={"martEV": known})
        code, log, data = run()
        check(f"a {what} price keeps its old date and turns red when old", data["prices"]["martEV"] == known and code == 1 and "::warning::martEV" in log)
    u.PRICE_SOURCES = {"martEV": lambda: {"ac": 0.65, "dc": 0.8, "sub": None}}
    seed(prices={"martEV": known})
    check("a fully read price is dated today", run()[2]["prices"]["martEV"]["checked"] == today)

    u.STATION_SOURCES = {"martev": broken}
    seed(stations=mart(5), sources={"martev": {"ok": "2020-01-01", "peak": 5}})
    code, log, data = run()
    check("a source blocked for too long turns the run red", code == 1 and "stations not readable" in log and data["sources"]["martev"]["ok"] == "2020-01-01")
    seed(stations=mart(5))
    code, log, data = run()
    check("a source without a record starts its clock now", code == 0 and data["sources"]["martev"] == {"ok": today, "peak": 5})

    seed(stations=mart(131))
    for n in (80, 50, 32):
        u.STATION_SOURCES = {"martev": lambda: mart(n)}
        data = run()[2]
    check("small drops are measured against the peak", len(data["stations"]) == 80 and data["sources"]["martev"]["peak"] == 131)

    def evp(*costs):
        return lambda: [u.station(41.5 + i / 100, 45.0, "EV Power", "evpower", cost=c) for i, c in enumerate(costs)]

    u.PRICED = ["EV Power"]
    net = {"ac": None, "dc": 0.76, "sub": None, "dcMax": 0.95, "checked": "2020-01-01"}

    def after(*costs):
        u.STATION_SOURCES = {"evpower": evp(*costs)}
        seed(stations=evp(0.76, 0.76, 0.76, 0.95)(), prices={"EV Power": net})
        code, log, data = run()
        return [s[5] for s in data["stations"]], data["prices"]["EV Power"], data["sources"]["evpower"], log

    rows, p, _, _ = after(0.76, 0.76, 0.76, 2.0)
    check("implausible station price and dcMax rejected", rows == [0.76, 0.76, 0.76, 0.95] and p == net)
    rows, p, _, _ = after(0.76, 0.76, 0.76, 0.95, 2.0)
    check("implausible price on a new station is not shown", rows == [0.76, 0.76, 0.76, 0.95, None] and p["dcMax"] == 0.95)
    rows, p, _, _ = after(0.76, None, 0.76, 0.95)
    check("one lost rate keeps that station's price", rows == [0.76, 0.76, 0.76, 0.95] and p["checked"] == today)
    rows, p, src, log = after(None, None, None, None)
    check("rates gone: prices kept, source failed", rows == [0.76, 0.76, 0.76, 0.95] and p == net and "had 4" in log)
    net["dcMax"] = 2.0
    check("dcMax jump rejected on the network price", after(0.76, 0.76, 0.76, 0.95)[1]["dcMax"] == 2.0)

# whole run, offline: a failing source keeps its previous rows; a fresh price is kept; a stale one turns the run red
with tempfile.TemporaryDirectory() as tmp:
    u.OUT = Path(tmp) / "ev.js"
    u.RETRY_PAUSE = 0
    rows = [u.station(41.7 + i / 100, 44.8, "martEV", "martev") for i in range(5)]
    u.STATION_SOURCES = {"martev": lambda: rows}
    u.PRICE_SOURCES = {n: (lambda: {"ac": 0.65, "dc": 0.8, "sub": None}) for n in ("martEV", "Electrify Georgia", "Charger Plus")}
    u.PRICED = ["martEV", "Electrify Georgia", "Charger Plus"]
    check("first run", u.main() == 0 and len(u.load_previous()["stations"]) == 5)

    def broken():
        raise OSError("blocked")

    u.STATION_SOURCES = {"martev": broken}
    u.PRICE_SOURCES = {n: broken for n in u.PRICED}
    check("failing source keeps old data, run stays green", u.main() == 0 and len(u.load_previous()["stations"]) == 5)
    check("price kept with its old date", u.load_previous()["prices"]["martEV"]["dc"] == 0.8)
    old = u.OUT.read_text(encoding="utf-8").replace(u.load_previous()["prices"]["martEV"]["checked"], "2020-01-01")
    u.OUT.write_text(old, encoding="utf-8")
    check("price unreadable for too long turns the run red", u.main() == 1)
    u.STATION_SOURCES = {"martev": lambda: rows[:2]}
    u.main()
    check("a big drop is rejected", len(u.load_previous()["stations"]) == 5)

print(f"OK: {ok} checks passed")
