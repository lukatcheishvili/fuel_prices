// Electricity tab: EV charging networks and their published price per kWh, built like the Fuel tab (podium, price
// cards, gaps, price table). Data: data/ev.js (scripts/update_ev.py, daily). Loaded after app.js and shares its
// globals (t, fmt, formatDate, createSegmented). map.js reads window.gfpEV for the charging-station pins.
(() => {
  // Fixed list: only these names and links ever reach the page, whatever the data file says.
  const NETWORKS = {
    "EV Power": "https://www.evpower.ge/en", "martEV": "https://martev.io/calculator/", "Electrify Georgia": "https://www.electrify.ge/datenva",
    "Charger Plus": "https://www.cplus.ge/eng", "E-Space": "https://e-space.ge/en/faq/", "MOVEO": "https://www.moveo.ge/", "EcoCars": null,
    "Solar Station": null, "ElectroUA": null, "Da-tene": null, "Other": null
  };
  const CONNECTORS = ["CCS2", "GB/T", "CHAdeMO", "Type 2", "Tesla"];
  const ICON = "assets/logos/ev.svg";
  const CHARGE_KWH = 50;          // "per 50 kWh charge", like the 50 L tank on the Fuel tab
  const TYPES = ["dc", "ac"];
  const FROM = new Set(["Electrify Georgia"]);   // this network publishes "from" prices: say so wherever its number appears
  const shown = (op, v) => (FROM.has(op) ? t("ev.from", { price: fmt(v) }) : fmt(v));
  const money = (op, v) => (FROM.has(op) ? t("ev.from", { price: `${fmt(v)} ₾` }) : `${fmt(v)} ₾`);
  const kw = n => t("ev.kw", { n });
  const fromLabel = op => (FROM.has(op) ? `<span class="ev-from">${t("ev.fromLabel")}</span>` : "");

  const data = window.evData || {};
  const num = v => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const price = v => { const p = num(v); return p !== null && p >= 0.2 && p <= 2.5 ? p : null; };
  const day = v => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
  const stations = (Array.isArray(data.stations) ? data.stations : [])
    .filter(s => Array.isArray(s) && num(s[0]) !== null && num(s[1]) !== null && Object.hasOwn(NETWORKS, s[2]))
    .map(s => ({ lat: s[0], lon: s[1], op: s[2], kw: num(s[3]), conns: CONNECTORS.filter(c => Array.isArray(s[4]) && s[4].includes(c)), price: price(s[5]) }));
  const prices = {};
  Object.keys(NETWORKS).forEach(op => {
    const p = data.prices && Object.hasOwn(data.prices, op) ? data.prices[op] : null;
    if (p) prices[op] = { ac: price(p.ac), dc: price(p.dc), sub: price(p.sub), dcMax: price(p.dcMax), checked: day(p.checked) };
  });
  const info = op => {
    const mine = stations.filter(s => s.op === op), kws = mine.map(s => s.kw).filter(k => k !== null);
    return { count: mine.length, maxKw: kws.length ? Math.max(...kws) : null };
  };

  // Networks with a price for the charging type, cheapest first; equal prices share a rank.
  function ranked(type) {
    const rows = Object.entries(prices).filter(([, p]) => p[type] !== null).map(([op, p]) => ({ op, price: p[type], ...info(op) }))
      .sort((a, b) => a.price - b.price || b.count - a.count);
    rows.forEach(r => { r.rank = rows.findIndex(x => x.price === r.price) + 1; r.gap = Math.round((r.price - rows[0].price) * 100) / 100; });
    return rows;
  }
  const isCheapest = (op, type) => ranked(type).some(r => r.op === op && r.rank === 1);

  const meta = r => [t("ev.stations", { n: r.count }), r.maxKw ? t("ev.upTo", { kw: r.maxKw }) : ""].filter(Boolean).join(" · ");
  // short = the phone wording, so nothing is cut off in the narrow podium rows
  function note(op, type, short) {
    const p = prices[op], s = short ? "Short" : "";
    if (!p) return "";
    if (FROM.has(op)) return t(`ev.noteFrom${s}`);
    if (op === "martEV") return t(`ev.noteCalc${s}`);   // its price is read from its own savings calculator
    if (type === "dc" && p.dcMax && p.dcMax > p.dc) return t(`ev.noteRange${s}`, { max: fmt(p.dcMax) });
    if (p.sub) return t(`ev.noteSub${s}`, { price: fmt(p.sub) });
    return "";
  }

  // ---------- rendering ----------
  let type = "dc";
  const $ = id => document.getElementById(id);
  const priceCell = (op, v, low) => v === null ? `<span class="none">${t("ev.noPrice")}</span>` : `<span class="price${low ? " cheapest" : ""}">${shown(op, v)}</span>`;

  function renderPodium() {
    const rows = ranked(type).filter(r => r.rank <= 3);
    $("evEyebrow").textContent = t("ev.eyebrow");
    $("evTitle").innerHTML = TYPES.map(k => `<span class="${k === type ? "current" : ""}">${t(`ev.title.${k}`)}</span>`).join("");
    // the OLDEST check among the prices shown: a price that could not be re-read keeps its old date
    const checked = Object.values(prices).filter(p => p.ac !== null || p.dc !== null).map(p => p.checked).filter(Boolean).sort();
    $("evMeta").textContent = checked.length ? t("ev.meta", { date: formatDate(checked[0]) }) : "";
    $("evPodium").innerHTML = rows.length ? rows.map((r, i) => `
      <div class="podium-row${i === 0 ? " first" : ""}">
        <div class="podium-pos${i === 0 ? " p1" : ""}">P${i + 1}</div>
        <img class="logo" src="${ICON}" alt="">
        <div class="podium-info">
          <div class="podium-company">${r.op}</div>
          <div class="podium-product"><span class="product-name"><span class="d-only">${meta(r)}</span><span class="m-only">${r.maxKw ? t("ev.upTo", { kw: r.maxKw }) : t("ev.stations", { n: r.count })}</span></span></div>
          <div class="podium-card" title="${note(r.op, type)}"><span class="d-only">${note(r.op, type)}</span><span class="m-only">${note(r.op, type, true)}</span></div>
        </div>
        <div class="podium-price">
          ${fromLabel(r.op)}<div class="value"><span class="num">${fmt(r.price)}</span><span class="currency">₾</span></div>
          ${r.gap === 0
            ? `<div class="podium-gap"><span class="badge solid"><span class="long">${t("podium.cheapest")}</span><span class="short">${t("podium.cheapestShort")}</span></span></div>`
            : `<div class="podium-gap">${t("ev.gap", { gap: fmt(r.gap) })}<span class="d-only">${t("ev.gapCharge", { amount: fmt(r.gap * CHARGE_KWH), kwh: CHARGE_KWH })}</span></div>`}
        </div>
      </div>`).join("") : `<div class="podium-row empty first">${t("ev.noData")}</div>`;
    const most = Math.max(...TYPES.map(k => ranked(k).filter(r => r.rank <= 3).length), 1);
    for (let i = Math.max(rows.length, 1); i < most; i++) {
      $("evPodium").insertAdjacentHTML("beforeend", `<div class="podium-row empty">${i === rows.length ? t("ev.noOther") : ""}</div>`);
    }
  }

  // One card per network that publishes a price or runs at least five stations; the rest are named in one line.
  function renderCards() {
    const ops = Object.keys(NETWORKS).filter(op => op !== "Other")
      .map(op => ({ op, p: prices[op], ...info(op) })).filter(x => x.count > 0 || x.p)
      .sort((a, b) => (a.p ? 0 : 1) - (b.p ? 0 : 1) || b.count - a.count);
    const main = ops.filter(x => x.p || x.count >= 5), rest = ops.filter(x => !(x.p || x.count >= 5));
    $("evCards").innerHTML = main.map(x => {
      const type = x.p && x.p.dc !== null ? "dc" : x.p && x.p.ac !== null ? "ac" : null;
      const other = type === "dc" && x.p.ac !== null ? `${t("ev.ac")} ${money(x.op, x.p.ac)} · ` : "";
      return `
      <div class="kpi-card">
        <p class="eyebrow">${x.op}</p>
        <div class="kpi-main">
          <div class="kpi-price">${type ? `${fromLabel(x.op)}${fmt(x.p[type])}<span class="currency">₾</span>` : "—"}</div>
          <div class="kpi-logos"><img class="logo" src="${ICON}" alt=""></div>
        </div>
        <div class="kpi-who"><strong>${type ? t(`ev.${type}`) : t("ev.appOnly")}</strong> · ${other}${meta(x)}</div>
      </div>`;
    }).join("");
    const others = info("Other").count;
    $("evMore").textContent = [
      rest.length ? t("ev.smaller", { list: rest.map(x => `${x.op} (${x.count})`).join(", ") }) : "",
      others ? t("ev.unknown", { n: others }) : ""
    ].filter(Boolean).join(" ");
  }

  function renderGaps() {
    $("evGaps").innerHTML = TYPES.map(type => {
      const rows = ranked(type), max = Math.max(0.01, ...rows.map(r => r.gap));
      return `<div class="ev-gap-card"><p class="eyebrow">${t(`ev.${type}`)}</p>` + (rows.map(r => `
        <div class="ev-gap-row${r.rank === 1 ? " low" : ""}">
          <span class="name">${r.op}</span>
          <span class="ev-track" aria-hidden="true"><span class="ev-stem" style="width:${(r.gap / max) * 100}%"></span><span class="ev-dot" style="left:${(r.gap / max) * 100}%"></span></span>
          <span class="val">${r.gap === 0 ? shown(r.op, r.price) : "+" + fmt(r.gap)}</span>
        </div>`).join("") || `<p class="section-sub">${t("ev.noData")}</p>`) + `</div>`;
    }).join("");
  }

  function renderTable() {
    const ops = Object.keys(NETWORKS).filter(op => op !== "Other" && (info(op).count || prices[op]))
      .sort((a, b) => ((prices[a]?.dc ?? prices[a]?.ac ?? 9) - (prices[b]?.dc ?? prices[b]?.ac ?? 9)) || info(b).count - info(a).count);
    const cols = [t("ev.colNetwork"), t("ev.colDc"), t("ev.colAc"), t("ev.colSub"), t("ev.colStations"), t("ev.colPower"), t("ev.colSource")];
    const row = op => {
      const p = prices[op] || { ac: null, dc: null, sub: null }, i = info(op), url = NETWORKS[op];
      const cells = [
        `<div class="company-cell"><img class="logo" src="${ICON}" alt="">${op}</div>`,
        priceCell(op, p.dc, p.dc !== null && isCheapest(op, "dc")), priceCell(op, p.ac, p.ac !== null && isCheapest(op, "ac")),
        p.sub === null ? "—" : fmt(p.sub), String(i.count), i.maxKw ? kw(i.maxKw) : "—",
        url ? `<a href="${url}" target="_blank" rel="noopener" aria-label="${t("ev.openAria", { name: op })}">${t("ev.sourceLink")}</a>` : "—"
      ];
      return `<tr>${cells.map((c, k) => `<td data-label="${cols[k]}"${k > 0 && k < 6 ? ' class="num"' : ""}>${c}</td>`).join("")}</tr>`;
    };
    $("evTable").innerHTML = `<thead><tr>${cols.map((c, k) => `<th scope="col"${k > 0 && k < 6 ? ' class="num"' : ""}>${c}</th>`).join("")}</tr></thead><tbody>${ops.map(row).join("")}</tbody>`;
  }

  function render() {
    renderPodium();
    renderCards();
    renderGaps();
    renderTable();
    $("evFoot").textContent = t("ev.foot");
  }

  // Rows for one charging station (map hover card and detail panel): its own published price if it has one,
  // otherwise the network's AC / DC prices; never a guess.
  function stationRows(s) {
    const p = prices[s.op], rows = [[t("map.power"), s.kw ? kw(s.kw) : "—"], [t("map.connectors"), s.conns.join(" · ") || "—"]];
    if (s.price !== null) rows.push([t("map.price"), fmt(s.price), false]);
    else if (p && (p.dc !== null || p.ac !== null)) {
      TYPES.forEach(k => { if (p[k] !== null) rows.push([t(`ev.${k}`), shown(s.op, p[k]), isCheapest(s.op, k)]); });
    } else rows.push([t("map.price"), t("ev.noPrice")]);
    return rows;
  }

  window.gfpEV = { stations, stationRows, note: op => note(op, prices[op] && prices[op].dc !== null ? "dc" : "ac"), relabel: render };

  const items = TYPES.map(key => ({ key, get label() { return t(`ev.${key}`); } }));
  createSegmented($("evSwitch"), items, type, key => { type = key; renderPodium(); });
  render();
})();
