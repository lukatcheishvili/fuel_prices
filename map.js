// Map tab: every fuel station of the five companies on a vector map, with the company logo on each pin.
// Loaded after app.js and shares its globals (t, settings, fuelData, categories, ranked, cardFor, cardName, levelLabel,
// LOGOS, fmt, formatDate, token). MapLibre itself (about 1 MB) is only fetched when the tab is opened for the first time,
// so the dashboard costs nothing and no map server is contacted before that.
// Station data: data/stations.js (positions only, from OpenStreetMap), built by scripts/update_stations.py.
// EV charging stations come from electric.js (window.gfpEV, data/ev.js) and show as one more network, "EV", with a bolt pin.
(() => {
  const MAPLIBRE = {  // pinned version + Subresource Integrity, like ECharts in index.html
    js: "https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/5.24.2/maplibre-gl.js",
    jsSri: "sha512-zucQQL96CjQYBCHpw5Yn/PH5rf1vWD7W8+oZibYGmUDPbbsDnBRTsSXM3yueylbOBfaUEaq7ktLmqPbnSCd6Nw==",
    css: "https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/5.24.2/maplibre-gl.css",
    cssSri: "sha512-KIMsMWIdnoG9OwZa+oaIafmbDonqck1UCmq+/zcUi2aaZ97N9QE6TqpTM+n36EO40HGh64hU/375zxtjx7WTyQ=="
  };
  const STYLE_URL = "https://tiles.openfreemap.org/styles/dark";   // vector tiles + labels; restyled below with the site tokens
  const GEORGIA = [[40.0, 41.05], [46.75, 43.65]];                 // default view: the whole country
  const FUEL_BRANDS = Object.keys(LOGOS);
  const EV = (window.gfpEV && window.gfpEV.stations) || [];   // already validated by electric.js
  const BRANDS = EV.length ? [...FUEL_BRANDS, "EV"] : FUEL_BRANDS;
  const icon = b => (b === "EV" ? "assets/logos/ev.svg" : LOGOS[b]);

  // Only well-formed rows with a known brand are used (the data file is generated, but never trust it blindly).
  const rawStations = window.fuelStations && window.fuelStations.stations;
  const ST = (Array.isArray(rawStations) ? rawStations : [])
    .filter(s => Array.isArray(s) && s.length === 3 && Number.isFinite(s[0]) && Number.isFinite(s[1]) && FUEL_BRANDS.includes(s[2]));
  const fuelCount = ST.length;
  EV.forEach((e, k) => ST.push([e.lat, e.lon, "EV", k]));   // rows: [lat, lon, network, index into EV]
  const generated = (window.fuelStations && /^\d{4}-\d{2}-\d{2}$/.test(window.fuelStations.generated)) ? window.fuelStations.generated : null;
  const countOf = b => ST.filter(s => s[2] === b).length;
  const evOf = i => EV[ST[i][3]];
  const nameOf = i => (ST[i][2] !== "EV" ? ST[i][2] : evOf(i).op === "Other" ? t("map.charger") : evOf(i).op);
  const kindOf = i => t(ST[i][2] === "EV" ? "map.charger" : "map.station");
  const netLabel = b => (b === "EV" ? t("map.ev") : b);

  const $ = id => document.getElementById(id);
  // Reject after `ms` so a hung CDN or tile host ends in the error message instead of "Loading the map..." forever.
  const withTimeout = (promise, ms, what) => Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error(what + " timed out")), ms))]);
  // Short messages for screen readers (the side panel itself is not a live region: panning would re-read the whole list).
  let liveTimer = 0;
  const announce = text => { clearTimeout(liveTimer); liveTimer = setTimeout(() => { $("mapLive").textContent = text; }, 400); };
  const canHover = window.matchMedia("(hover: hover)").matches;
  const state = { map: null, active: new Set(BRANDS), selected: null, building: null, failed: false, hover: null, hoverIdx: null };

  // ---------- distance, prices, card ----------
  const km = (a, b) => {
    const r = Math.PI / 180, dy = (a[0] - b[0]) * 111.32, dx = (a[1] - b[1]) * 111.32 * Math.cos(a[0] * r);
    return Math.hypot(dx, dy);
  };
  const center = () => { if (state.map) { const c = state.map.getCenter(); return [c.lat, c.lng]; } return [42.3, 43.4]; };

  // The five fuels of one company; the cheapest company per fuel is marked with the red square (same rule as the Price board).
  function pricesHTML(brand) {
    const row = fuelData.find(r => r.company === brand);
    return `<ul class="map-prices">` + categories.map(cat => {
      const p = row && cat.pick(row);
      if (!p) return `<li class="na"><span>${cat.label}</span><b>${t("map.notSold")}</b></li>`;
      const low = ranked(cat).filter(r => r.rank === 1).some(r => r.company === brand);
      return `<li class="${low ? "low" : ""}"><span>${cat.label}</span><b>${fmt(p.price)}</b></li>`;
    }).join("") + `</ul>`;
  }
  function cardLine(brand) {
    const c = cardFor(brand);
    if (c.none) return t("card.none");
    const name = c.levels.length > 1 ? `${cardName(c)} ${levelLabel(c, c.level)}` : cardName(c);
    return t("map.card", { card: name, discount: fmt(c.discount) });
  }
  const headHTML = i => `<div class="map-head"><img src="${icon(ST[i][2])}" alt=""><div><b>${nameOf(i)}</b><span>${nameOf(i) === kindOf(i) ? t("map.ev") : kindOf(i)}</span></div></div>`;
  // Fuel station: today's five prices and the loyalty-card line. Charging station: power, connectors, price per kWh.
  function bodyHTML(i, heading) {
    if (ST[i][2] !== "EV") return `${heading ? `<p class="map-prices-title">${t("map.pricesToday")}</p>` : ""}${pricesHTML(ST[i][2])}<p class="map-cardline">${cardLine(ST[i][2])}</p>`;
    const s = evOf(i), note = window.gfpEV.note(s.op);
    return `<ul class="map-prices">` + window.gfpEV.stationRows(s).map(([label, value, low]) => `<li class="${low ? "low" : ""}"><span>${label}</span><b>${value}</b></li>`).join("") +
      `</ul>${note ? `<p class="map-cardline">${note}</p>` : ""}`;
  }
  const cardHTML = i => headHTML(i) + bodyHTML(i, false);

  // ---------- side panel (works without the map: the list is the accessible alternative to the pins) ----------
  function inView() {
    const c = center(), bb = state.map ? state.map.getBounds() : null;
    return ST.map((s, i) => ({ s, i, d: km([s[0], s[1]], c) }))
      .filter(x => state.active.has(x.s[2]) && (!bb || bb.contains([x.s[1], x.s[0]])))
      .sort((a, b) => a.d - b.d);
  }
  function renderList() {
    const list = $("mapList"); if (!list) return;
    const v = inView();
    $("mapCount").textContent = ST.length ? t(state.map ? "map.inView" : "map.total", { n: v.length }) : "";
    list.innerHTML = v.slice(0, 40).map(x => `
      <button type="button" class="map-st" data-i="${x.i}"><img src="${icon(x.s[2])}" alt=""><span><b>${nameOf(x.i)}</b><small>${kindOf(x.i)}</small></span>
        <span class="km">${t("map.km", { d: x.d < 10 ? x.d.toFixed(1) : Math.round(x.d) })}</span></button>`).join("")
      || `<p class="empty">${t(ST.length ? "map.empty" : "map.noData")}</p>`;
    if (v.length > 40) list.insertAdjacentHTML("beforeend", `<p class="empty">${t("map.showing", { n: 40 })}</p>`);
  }
  function renderSide() {
    const side = $("mapSide");
    if (state.selected == null) {
      side.innerHTML = `
        <div class="map-block"><p class="eyebrow">${t("map.networks")}</p><ul class="map-nets">` + BRANDS.map(b => `
          <li><button type="button" class="map-net" data-b="${b}" aria-pressed="${state.active.has(b)}" aria-label="${b === "EV" ? t("map.toggleEv") : t("map.toggle", { name: b })}">
            <span class="box"></span><img src="${icon(b)}" alt=""><span class="name">${netLabel(b)}</span><span class="n">${countOf(b)}</span></button></li>`).join("") + `</ul></div>
        <div class="map-listhead"><p class="eyebrow"><span>${t("map.nearest")}</span><span id="mapCount"></span></p></div>
        <div class="map-list" id="mapList" role="group" aria-label="${t("map.list")}"></div>`;
      renderList();
    } else {
      const s = ST[state.selected];
      side.innerHTML = `<div class="map-detail"><button type="button" class="map-back">${t("map.back")}</button>
        ${headHTML(state.selected)}${bodyHTML(state.selected, true)}
        <a class="map-open" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${s[0]},${s[1]}">${t("map.directions")}</a></div>`;
    }
  }
  function select(i, opts = {}) {
    const prev = state.selected;
    state.selected = i;
    hideHover();
    if (state.map && state.map.getSource("sel")) {
      state.map.getSource("sel").setData(i == null ? { type: "FeatureCollection", features: [] }
        : { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [ST[i][1], ST[i][0]] } });
      state.map.setPaintProperty("sel-ring", "circle-translate", beside.has(i) ? [19, -19] : [0, 0]);   // the ring follows a pin drawn beside
      if (i != null) state.map.flyTo({ center: [ST[i][1], ST[i][0]], zoom: Math.max(state.map.getZoom(), 14.5), duration: 900 });
    }
    renderSide();
    if (!canHover) (i != null ? $("mapSide") : $("mapCanvas")).scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });   // phones: details sit below the map; going back shows the map again
    announce(i != null ? `${nameOf(i)} · ${kindOf(i)}` : t(state.map ? "map.inView" : "map.total", { n: inView().length }));
    if (opts.focus) {  // keyboard users: land on the back button, and return to the list item on the way back
      const el = i != null ? document.querySelector(".map-back") : document.querySelector(`.map-st[data-i="${prev}"]`) || document.querySelector(".map-net");
      if (el) el.focus({ preventScroll: true });
    }
  }
  $("mapSide").addEventListener("click", e => {
    const net = e.target.closest(".map-net"), st = e.target.closest(".map-st");
    if (net) {
      const b = net.dataset.b;
      state.active.has(b) ? state.active.delete(b) : state.active.add(b);
      pushData();
      renderSide();
      const again = document.querySelector(`.map-net[data-b="${b}"]`); if (again) again.focus({ preventScroll: true });
    } else if (st) select(+st.dataset.i, { focus: true });
    else if (e.target.closest(".map-back")) select(null, { focus: true });
  });

  // ---------- hover card ----------
  const OFFSETS = { bottom: [0, -22], "bottom-left": [10, -22], "bottom-right": [-10, -22], top: [0, 22], "top-left": [10, 22], "top-right": [-10, 22], left: [22, 0], right: [-22, 0] };
  // Where the hover card goes: above the pin, else below, else beside it (shifted so it never leaves the map).
  function placeCard(i, w, h) {
    const m = state.map, p = m.project([ST[i][1], ST[i][0]]), W = m.getContainer().clientWidth, H = m.getContainer().clientHeight;
    const side = p.x < w / 2 ? "-left" : p.x > W - w / 2 ? "-right" : "";
    if (p.y >= h + 24) return { anchor: "bottom" + side, offset: OFFSETS["bottom" + side] };
    if (H - p.y >= h + 24) return { anchor: "top" + side, offset: OFFSETS["top" + side] };
    const anchor = p.x < W / 2 ? "left" : "right";
    const top = Math.min(Math.max(p.y - h / 2, 8), Math.max(8, H - h - 8));
    return { anchor, offset: [anchor === "left" ? 22 : -22, top - (p.y - h / 2)] };
  }
  function hideHover() { if (state.hover) state.hover.remove(); state.hover = null; state.hoverIdx = null; }
  function showHover(i) {
    if (state.hoverIdx === i) return;
    hideHover();
    state.hoverIdx = i;
    const html = cardHTML(i);
    const open = (w, h) => new maplibregl.Popup({ closeButton: false, closeOnClick: false, focusAfterOpen: false, maxWidth: "280px", className: "map-hover", ...placeCard(i, w, h) })
      .setLngLat([ST[i][1], ST[i][0]]).setHTML(html).addTo(state.map);
    const probe = open(300, 350), box = probe.getElement(), w = box.offsetWidth, h = box.offsetHeight;   // measure, then place with the real size
    probe.remove();
    state.hover = open(w, h);
  }

  // ---------- map ----------
  const beside = new Set(ST.map((s, i) => (s[2] === "EV" && ST.slice(0, fuelCount).some(f => km(f, s) < 0.03) ? i : -1)).filter(i => i >= 0));
  const fc = () => ({ type: "FeatureCollection", features: ST.map((s, i) => ({ type: "Feature", properties: { i, brand: s[2], beside: beside.has(i) }, geometry: { type: "Point", coordinates: [s[1], s[0]] } }))
    .filter(f => state.active.has(f.properties.brand)) });
  function pushData() { if (state.map && state.map.getSource("st")) state.map.getSource("st").setData(fc()); }

  // OpenFreeMap's dark style recoloured with the site tokens (neutral greys only; the logos carry all the colour).
  function restyle(style) {
    const c = { land: token("--map-land"), park: token("--map-park"), water: token("--map-water"), building: token("--map-building"), road: token("--map-road"),
      major: token("--map-road-major"), motorway: token("--stem"), label: token("--map-label"), labelBig: token("--body-on-elevated"), halo: token("--canvas"), boundary: token("--muted") };
    const set = (l, k, v) => { (l.paint = l.paint || {})[k] = v; };
    for (const l of style.layers) {
      const id = l.id;
      if (l.type === "background") set(l, "background-color", c.halo);
      else if (id === "water") set(l, "fill-color", c.water);
      else if (/^land(cover|use)/.test(id)) { set(l, "fill-color", /park|wood/.test(id) ? c.park : c.land); set(l, "fill-opacity", 1); }
      else if (id === "building") { set(l, "fill-color", c.building); set(l, "fill-outline-color", c.road); set(l, "fill-opacity", 1); }
      else if (l.type === "line") {
        if (/casing/.test(id)) set(l, "line-color", c.halo);
        else if (/motorway/.test(id)) set(l, "line-color", c.motorway);
        else if (/major/.test(id)) set(l, "line-color", c.major);
        else if (/minor|path|pier/.test(id)) set(l, "line-color", c.road);
        else if (/railway/.test(id)) set(l, "line-color", c.road);
        else if (/boundary/.test(id)) set(l, "line-color", c.boundary);
        else if (id === "waterway") set(l, "line-color", c.water);
      } else if (l.type === "symbol" && l.layout && l.layout["text-field"]) {
        set(l, "text-color", /^place_(city|state|country)/.test(id) ? c.labelBig : c.label);
        set(l, "text-halo-color", c.halo); set(l, "text-halo-width", 1.2);
      }
    }
  }
  async function loadStyle() {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 15000);
    const res = await fetch(STYLE_URL, { signal: ctl.signal }).finally(() => clearTimeout(timer));
    if (!res.ok) throw new Error("style " + res.status);
    const style = await res.json();
    try { restyle(style); } catch (e) { /* upstream style changed shape: keep the stock dark style */ }
    return style;
  }
  let libPromise = null;
  function loadLib() {
    if (window.maplibregl) return Promise.resolve();
    if (libPromise) return libPromise;
    libPromise = new Promise((resolve, reject) => {
      const link = document.createElement("link");
      link.rel = "stylesheet"; link.href = MAPLIBRE.css; link.integrity = MAPLIBRE.cssSri; link.crossOrigin = "anonymous";
      document.head.insertBefore(link, document.head.firstChild);   // first, so index.html's own CSS (later in the document) wins every tie
      const sc = document.createElement("script");
      sc.src = MAPLIBRE.js; sc.integrity = MAPLIBRE.jsSri; sc.crossOrigin = "anonymous"; sc.referrerPolicy = "no-referrer";
      sc.onload = resolve;
      sc.onerror = () => { libPromise = null; reject(new Error("maplibre")); };
      document.head.appendChild(sc);
    });
    return libPromise;
  }
  // Round logo badge (canvas background, white ring) as ImageData for map.addImage; logos are same-origin files.
  const badge = brand => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const S = 72, ring = 4, cv = document.createElement("canvas"); cv.width = cv.height = S;
      const x = cv.getContext("2d");
      x.beginPath(); x.arc(S / 2, S / 2, S / 2 - ring / 2, 0, Math.PI * 2); x.fillStyle = token("--canvas"); x.fill();
      x.lineWidth = ring; x.strokeStyle = token("--ink"); x.stroke();
      const box = S * 0.6, r = Math.min(box / img.width, box / img.height), w = img.width * r, h = img.height * r;
      x.drawImage(img, (S - w) / 2, (S - h) / 2, w, h);
      resolve(x.getImageData(0, 0, S, S));
    };
    img.onerror = reject;
    img.src = icon(brand);
  });
  const controlTitles = () => {
    const set = (sel, text) => document.querySelectorAll(`#mapCanvas ${sel}`).forEach(b => { b.title = text; b.setAttribute("aria-label", text); });
    set(".maplibregl-ctrl-zoom-in", t("map.zoomIn")); set(".maplibregl-ctrl-zoom-out", t("map.zoomOut")); set(".map-recenter", t("map.recenter"));
  };
  const fitHome = animate => state.map.fitBounds(GEORGIA, { padding: 24, duration: animate ? 900 : 0 });

  async function build() {
    await withTimeout(loadLib(), 20000, "MapLibre");
    const [style, images] = await Promise.all([loadStyle(), Promise.all(BRANDS.map(badge))]);
    const font = (style.layers.find(l => l.id === "place_city") || { layout: {} }).layout["text-font"] || ["Noto Sans Regular"];
    let map;
    try {
    map = new maplibregl.Map({ container: "mapCanvas", style, bounds: GEORGIA, fitBoundsOptions: { padding: 24 }, minZoom: 4.4, maxZoom: 18,
      attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false,
      cooperativeGestures: !canHover,   // touch: one finger scrolls the page, two fingers move the map
      locale: { "NavigationControl.ZoomIn": t("map.zoomIn"), "NavigationControl.ZoomOut": t("map.zoomOut"), "AttributionControl.ToggleAttribution": t("map.attribToggle"), "CooperativeGesturesHandler.MobileHelpText": t("map.gesture") } });
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
    state.attrib = null;
    const addAttrib = () => {
      if (state.attrib) map.removeControl(state.attrib);
      state.attrib = new maplibregl.AttributionControl({ compact: true, customAttribution: t("map.attrib") });
      map.addControl(state.attrib, "bottom-right");
      const box = $("mapCanvas").querySelector(".maplibregl-ctrl-attrib");
      if (box) { box.classList.remove("maplibregl-compact-show"); box.removeAttribute("open"); }   // collapsed to the (i) button: the open box covered the scale on phones
    };
    addAttrib();
    state.addAttrib = addAttrib;

    // Recenter button: in the same group as zoom in / zoom out, flies back to the default (whole-country) view.
    const re = document.createElement("button");
    re.type = "button"; re.className = "map-recenter";
    re.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"/></svg>`;
    re.onclick = () => fitHome(true);
    $("mapCanvas").querySelector(".maplibregl-ctrl-top-left .maplibregl-ctrl-group").appendChild(re);
    controlTitles();

    // If no map tile has arrived after 10 s (tile host down or blocked), say so instead of "Loading" forever; pins and list still work.
    const tileWait = setTimeout(() => { state.noTiles = true; $("mapStatus").textContent = t("map.failed"); }, 10000);
    map.on("data", e => {
      if (e.sourceId !== "openmaptiles" || !e.tile) return;
      clearTimeout(tileWait); state.noTiles = false; $("mapStatus").textContent = "";
    });
    await withTimeout(new Promise(r => map.once("load", r)), 20000, "map load");
    BRANDS.forEach((b, k) => map.addImage("pin-" + b, images[k], { pixelRatio: 2 }));
    map.addSource("st", { type: "geojson", data: fc(), cluster: true, clusterRadius: 46, clusterMaxZoom: 12 });
    map.addSource("sel", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "clusters", type: "circle", source: "st", filter: ["has", "point_count"],
      paint: { "circle-color": token("--canvas-elevated"), "circle-radius": ["step", ["get", "point_count"], 17, 10, 21, 50, 27], "circle-stroke-color": token("--ink"), "circle-stroke-width": 1 } });
    map.addLayer({ id: "cluster-count", type: "symbol", source: "st", filter: ["has", "point_count"],
      layout: { "text-field": "{point_count_abbreviated}", "text-font": font, "text-size": 13, "text-allow-overlap": true }, paint: { "text-color": token("--ink") } });
    map.addLayer({ id: "sel-ring", type: "circle", source: "sel", paint: { "circle-radius": 24, "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": token("--ink"), "circle-stroke-width": 2 } });
    map.addLayer({ id: "stations", type: "symbol", source: "st", filter: ["!", ["has", "point_count"]],
      layout: { "icon-image": ["concat", "pin-", ["get", "brand"]], "icon-size": ["interpolate", ["linear"], ["zoom"], 6, 0.5, 11, 0.64, 15, 0.82], "icon-offset": ["case", ["get", "beside"], ["literal", [24, -24]], ["literal", [0, 0]]], "icon-allow-overlap": true, "icon-ignore-placement": true } });

    map.on("click", "stations", e => select(e.features[0].properties.i));
    map.on("click", "clusters", async e => {
      const f = e.features[0], z = await map.getSource("st").getClusterExpansionZoom(f.properties.cluster_id);
      map.easeTo({ center: f.geometry.coordinates, zoom: z + 0.4 });
    });
    map.on("click", e => { if (state.selected != null && !map.queryRenderedFeatures(e.point, { layers: ["stations", "clusters"] }).length) select(null); });
    for (const layer of ["stations", "clusters"]) {
      map.on("mouseenter", layer, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; if (layer === "stations") hideHover(); });
    }
    if (canHover) map.on("mousemove", "stations", e => { if (state.selected == null || e.features[0].properties.i !== state.selected) showHover(e.features[0].properties.i); });
    map.on("movestart", hideHover);
    let raf = 0;
    map.on("moveend", () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { if (state.selected == null) { renderList(); announce(t("map.inView", { n: inView().length })); } }); });
    state.map = map;   // only now: a half-built map must never be resized or queried
    if (state.selected != null) select(state.selected);
    renderList();
    window.__gfpMap = map;   // handle for tests
    } catch (err) { if (map) map.remove(); throw err; }
  }

  function text() {
    $("mapSub").textContent = fuelCount ? t(canHover ? "map.sub" : "map.subTouch", { n: fuelCount, m: EV.length }) : t("map.noData");   // phones have no hover: they tap
    $("mapFoot").textContent = t("map.foot", { date: generated ? formatDate(generated) : "–" });
    $("mapCanvas").setAttribute("aria-label", t("map.title"));
  }

  window.gfpMap = {
    // Called when the tab becomes visible: first time builds the map, later times just re-measure it.
    show() {
      text(); renderSide();
      if (state.map) { state.map.resize(); return; }
      if (state.building) return;
      if (!ST.length) { $("mapStatus").textContent = t("map.noData"); return; }
      state.failed = false;
      $("mapStatus").textContent = t("map.loading");
      state.building = build().catch(err => {
        console.warn("Map could not be built:", err && err.message);
        state.failed = true; state.building = null; if (!window.maplibregl) libPromise = null;   // the next time the tab is opened it tries again
        $("mapStatus").textContent = t("map.failed");
      });
    },
    // Language or settings changed: re-render every text (and the card line, which follows the user's loyalty level).
    relabel() {
      text();
      renderSide();
      if (state.map) {
        controlTitles();
        state.addAttrib();
        const abtn = $("mapCanvas").querySelector(".maplibregl-ctrl-attrib-button"); if (abtn) { abtn.title = t("map.attribToggle"); abtn.setAttribute("aria-label", t("map.attribToggle")); }
        const gest = $("mapCanvas").querySelector(".maplibregl-cooperative-gesture-screen"); if (gest) gest.setAttribute("data-help", t("map.gesture"));
      }
      if (!ST.length) $("mapStatus").textContent = t("map.noData");
      if (state.hover) { const i = state.hoverIdx; state.hoverIdx = null; showHover(i); }
      if (state.failed || state.noTiles) $("mapStatus").textContent = t("map.failed");
    }
  };
  text();
})();
