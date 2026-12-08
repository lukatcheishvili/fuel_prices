// /stats: the private visitor statistics page. All numbers come from /api/stats, which needs the stats key.
(() => {
  "use strict";
  const SETTINGS_KEY = "gfp.settings.v1", KEY_STORE = "gfp.statsKey";
  const LANGS = [{ key: "en", label: "English" }, { key: "ka", label: "ქართული" }, { key: "ru", label: "Русский" }];
  const RANGES = [7, 30, 90, 365];
  // Redis commands are billed, so refreshing is cheap and only while someone is looking: the live numbers
  // (2-3 commands) every 30 s until 10 minutes pass without any mouse/keyboard/touch; the period numbers
  // (2 commands per day of range) only on load, on a range change, and when coming back after 5+ minutes.
  const LIVE_EVERY_MS = 30e3, IDLE_STOP_MS = 10 * 60e3, PERIOD_STALE_MS = 5 * 60e3;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = {
    get: k => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* blocked */ } },
    del: k => { try { localStorage.removeItem(k); } catch { /* blocked */ } },
  };

  // ---------- language (shared with the site's Settings) ----------
  let lang = (() => {
    try { const l = JSON.parse(store.get(SETTINGS_KEY) || "null")?.lang; return LANGS.some(x => x.key === l) ? l : "en"; } catch { return "en"; }
  })();
  const t = (key, vars) => {
    let s = (window.I18N[lang] || {})[key] ?? window.I18N.en[key];
    if (s == null) return key;
    return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)) : s;
  };
  const nf = () => new Intl.NumberFormat(lang === "ka" ? "ka-GE" : lang);
  const num = n => nf().format(n);

  const css = getComputedStyle(document.documentElement);
  const token = name => css.getPropertyValue(name).trim();

  // ---------- state ----------
  const state = { key: null, range: 30, period: null, live: null, charts: {}, liveTimer: 0, periodReq: 0, periodAt: 0, lastActive: 0 };

  // ---------- API ----------
  class AuthError extends Error {}
  async function api(query) {
    const res = await fetch(`/api/stats?${query}`, { headers: { Authorization: `Bearer ${state.key}` }, cache: "no-store" });
    if (res.status === 401) throw new AuthError();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  // ---------- static text ----------
  function applyStatic() {
    document.documentElement.lang = lang;
    document.title = t("stats.title");
    document.querySelectorAll("[data-i18n]").forEach(el => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll("[data-i18n-aria]").forEach(el => el.setAttribute("aria-label", t(el.dataset.i18nAria)));
    document.querySelectorAll("#langSeg button").forEach(b => b.setAttribute("aria-checked", b.dataset.key === lang));
    $("range").innerHTML = RANGES.map(n =>
      `<button type="button" role="radio" data-n="${n}" aria-checked="${n === state.range}">${esc(t("stats.days", { n }))}</button>`).join("");
  }

  // ---------- labels for the values stored on the server ----------
  const regionNames = () => { try { return new Intl.DisplayNames([lang], { type: "region" }); } catch { return null; } };
  const LABELS = {
    tab: k => t(`nav.${k}`),
    ref: k => (k === "direct" ? t("stats.v.direct") : k),
    cc: k => { try { return regionNames()?.of(k) || k; } catch { return k; } },
    dev: k => t(`stats.v.${k}`),
    lang: k => LANGS.find(l => l.key === k)?.label || k,
    fuel: k => t(`fuel.${k}`),
    nr: k => t(`stats.v.${k}`),
    depth: k => t(`stats.v.depth.${k}`),
    t: k => t(`stats.v.t.${k}`),
    feat: k => t(`stats.v.feat.${k}`),
  };
  // Lists with a natural order keep it; the rest are sorted by count.
  const FIXED_ORDER = { depth: ["1", "2", "3", "4", "5"], t: ["lt10", "10_30", "30_60", "60_180", "gt180"] };
  const TOP_N = 8;

  // ---------- layout: one card per chart / list ----------
  const CARDS = [
    { id: "trend", kind: "chart", size: "s6" },
    { id: "minute", kind: "chart", size: "s3" },
    { id: "hours", kind: "chart", size: "s3" },
    { group: "tab" }, { group: "ref" }, { group: "cc" },
    { group: "dev" }, { group: "lang" }, { group: "nr" },
    { group: "fuel", size: "s3" }, { group: "feat", size: "s3" },
    { group: "depth", size: "s3" }, { group: "t", size: "s3" },
  ];

  function buildGrid() {
    disposeCharts();
    $("grid").innerHTML = CARDS.map(c => {
      if (c.kind === "chart") {
        const legend = c.id === "trend"
          ? `<div class="legend" aria-hidden="true"><span><i style="background:var(--ink)"></i>${esc(t("stats.legend.visitors"))}</span><span><i style="background:var(--body)"></i>${esc(t("stats.legend.views"))}</span></div>` : "";
        return `<article class="card ${c.size}"><h3>${esc(t(`stats.${c.id}.title`))}</h3><p class="sub">${esc(t(`stats.${c.id}.sub`))}</p>${legend}
          <div class="chart ${c.id === "trend" ? "tall" : ""}" id="chart-${c.id}" role="img"></div><table class="sr-only" id="table-${c.id}"></table></article>`;
      }
      return `<article class="card ${c.size || ""}"><h3>${esc(t(`stats.list.${c.group}.title`))}</h3><p class="sub">${esc(t(`stats.list.${c.group}.sub`))}</p><ul class="rank" id="rank-${c.group}"></ul></article>`;
    }).join("");
  }

  // ---------- rendering ----------
  function renderKpis() {
    const p = state.period, live = state.live;
    const today = p?.daily.at(-1) || { pv: 0, uv: 0 };
    const kpi = (eyebrow, value, sub, dot) =>
      `<div class="kpi-card"><p class="eyebrow">${dot ? '<i class="live-dot" aria-hidden="true"></i>' : ""}${esc(eyebrow)}</p><span class="kpi-value">${esc(value)}</span><p class="kpi-sub">${esc(sub)}</p></div>`;
    $("kpis").innerHTML =
      kpi(t("stats.kpi.live"), live ? num(live.live) : "–", t("stats.kpi.liveSub"), live && live.live > 0) +
      kpi(t("stats.kpi.visitorsToday"), p ? num(today.uv) : "–", t("stats.kpi.todaySub")) +
      kpi(t("stats.kpi.viewsToday"), p ? num(today.pv) : "–", t("stats.kpi.todaySub")) +
      kpi(t("stats.kpi.visitorsPeriod", { n: state.range }), p ? num(p.visitors) : "–", p ? t("stats.kpi.viewsPeriod", { views: num(p.views) }) : "");
  }

  function renderRank(group) {
    const el = $(`rank-${group}`);
    if (!el) return;
    const raw = state.period?.lists[group] || {};
    let items;
    if (group === "depth") {  // "reached section k" = visits whose deepest section was k or lower down
      const counts = FIXED_ORDER.depth.map(k => raw[k] || 0);
      items = FIXED_ORDER.depth.map((k, i) => ({ key: k, n: counts.slice(i).reduce((a, b) => a + b, 0) }));
    } else if (FIXED_ORDER[group]) {
      items = FIXED_ORDER[group].map(k => ({ key: k, n: raw[k] || 0 }));
    } else {
      items = Object.entries(raw).map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n).slice(0, TOP_N);
    }
    const base = group === "depth" ? items[0].n : Object.values(raw).reduce((a, b) => a + b, 0);
    if (!base) { el.innerHTML = `<li class="empty">${esc(t("stats.empty"))}</li>`; return; }
    const top = Math.max(...items.map(i => i.n)) || 1;
    el.innerHTML = items.map(i => {
      const pct = group === "feat" ? "" : `<b>${Math.round(100 * i.n / base)}%</b>`;
      return `<li><span class="name">${esc(LABELS[group](i.key))}</span><span class="val">${pct}${num(i.n)}</span>` +
             `<span class="bar"><i style="width:${(100 * i.n / top).toFixed(1)}%"></i></span></li>`;
    }).join("");
  }

  const dayLabel = iso => { const [, m, d] = iso.split("-"); return `${d} ${t("date.months").split(" ")[m - 1]}`; };

  function chartOf(id) {
    const el = $(`chart-${id}`);
    if (!el || !el.offsetWidth) return null;  // never size a chart while it is hidden
    return state.charts[id] || (state.charts[id] = echarts.init(el));
  }
  function disposeCharts() { Object.values(state.charts).forEach(c => c.dispose()); state.charts = {}; }

  const baseOption = () => {
    const C = { ink: token("--ink"), body: token("--body"), hair: token("--hairline"), elevated: token("--canvas-elevated"), font: token("--font") };
    return {
      C,
      common: {
        textStyle: { fontFamily: C.font },
        grid: { left: 40, right: 12, top: 12, bottom: 28 },
        tooltip: {
          trigger: "axis", confine: true, backgroundColor: C.elevated, borderWidth: 0, padding: [10, 14],
          textStyle: { color: C.ink, fontFamily: C.font, fontSize: 12 }, extraCssText: "border-radius:0;box-shadow:none;",
          axisPointer: { type: "line", lineStyle: { color: C.body, width: 1, type: "solid" } },
        },
      },
      xAxis: (data, extra = {}) => ({
        type: "category", data, boundaryGap: extra.boundaryGap ?? true, axisTick: { show: false },
        axisLine: { lineStyle: { color: C.hair } }, axisLabel: { color: C.body, fontSize: 11, hideOverlap: true, ...extra.label },
      }),
      yAxis: { type: "value", minInterval: 1, axisLine: { show: false }, axisTick: { show: false },
        splitLine: { lineStyle: { color: C.hair, type: "solid" } }, axisLabel: { color: C.body, fontSize: 11 } },
    };
  }

  function setTable(id, head, rows) {
    $(`table-${id}`).innerHTML = `<thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${
      rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody>`;
  }

  function renderTrend() {
    const p = state.period;
    if (!p) return;
    const chart = chartOf("trend");
    const days = p.daily;
    setTable("trend", ["", t("stats.legend.visitors"), t("stats.legend.views")], days.map(d => [d.day, d.uv, d.pv]));
    $("chart-trend").setAttribute("aria-label", `${t("stats.trend.title")}: ${t("stats.kpi.viewsPeriod", { views: num(p.views) })}`);
    if (!chart) return;
    const B = baseOption();
    chart.setOption({
      ...B.common, color: [B.C.body, B.C.ink],
      xAxis: B.xAxis(days.map(d => dayLabel(d.day)), { boundaryGap: false, label: { interval: "auto" } }),
      yAxis: B.yAxis,
      tooltip: { ...B.common.tooltip, formatter: ps => `<div style="color:${B.C.body};margin-bottom:4px">${esc(days[ps[0].dataIndex].day)}</div>` +
        ps.map(s => `<div style="display:flex;justify-content:space-between;gap:24px"><span>${esc(s.seriesName)}</span><b>${num(s.value)}</b></div>`).join("") },
      series: [  // views first, so the white visitors line is drawn on top when the two are equal
        { name: t("stats.legend.views"), type: "line", data: days.map(d => d.pv), symbol: "none", lineStyle: { width: 2, color: B.C.body }, itemStyle: { color: B.C.body } },
        { name: t("stats.legend.visitors"), type: "line", data: days.map(d => d.uv), symbol: "none", lineStyle: { width: 2, color: B.C.ink }, itemStyle: { color: B.C.ink } },
      ],
    }, true);
  }

  function renderMinutes() {
    const live = state.live;
    if (!live) return;
    const chart = chartOf("minute");
    setTable("minute", ["", t("stats.legend.views")], live.minutes.map(m => [m.t, m.n]));
    $("chart-minute").setAttribute("aria-label", `${t("stats.minute.title")}: ${live.minutes.reduce((s, m) => s + m.n, 0)}`);
    if (!chart) return;
    const B = baseOption();
    chart.setOption({
      ...B.common,
      xAxis: B.xAxis(live.minutes.map(m => m.t), { label: { interval: 4 } }),
      yAxis: B.yAxis,
      tooltip: { ...B.common.tooltip, formatter: ps => `${esc(ps[0].name)}<br><b>${num(ps[0].value)}</b>` },
      series: [{ type: "bar", data: live.minutes.map(m => m.n), barMaxWidth: 10, itemStyle: { color: B.C.body }, emphasis: { itemStyle: { color: B.C.ink } } }],
    }, true);
  }

  function renderHours() {
    const p = state.period;
    if (!p) return;
    const chart = chartOf("hours");
    const hours = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0"));
    const data = hours.map(h => p.lists.h?.[h] || 0);
    const peak = Math.max(...data);
    setTable("hours", ["", t("stats.legend.views")], hours.map((h, i) => [`${h}:00`, data[i]]));
    $("chart-hours").setAttribute("aria-label", `${t("stats.hours.title")}${peak ? `: ${hours[data.indexOf(peak)]}:00` : ""}`);
    if (!chart) return;
    const B = baseOption();
    chart.setOption({
      ...B.common,
      xAxis: B.xAxis(hours, { label: { interval: 2 } }),
      yAxis: B.yAxis,
      tooltip: { ...B.common.tooltip, formatter: ps => `${esc(ps[0].name)}:00<br><b>${num(ps[0].value)}</b>` },
      series: [{ type: "bar", barMaxWidth: 14, emphasis: { itemStyle: { color: B.C.ink } },
        data: data.map(v => ({ value: v, itemStyle: { color: peak && v === peak ? token("--primary") : B.C.body } })) }],
    }, true);
  }

  function renderPeriod() {
    renderKpis();
    renderTrend();
    renderHours();
    CARDS.filter(c => c.group).forEach(c => renderRank(c.group));
  }
  const renderAll = () => { renderPeriod(); renderMinutes(); };

  // ---------- loading ----------
  const banner = msg => { $("banner").hidden = !msg; $("banner").textContent = msg || ""; };
  const stamp = () => {
    $("updated").textContent = t("stats.updated", { time: new Date().toLocaleTimeString(lang, { timeZone: "Asia/Tbilisi", hour: "2-digit", minute: "2-digit", second: "2-digit" }) });
  };

  async function loadPeriod() {
    const req = ++state.periodReq;
    const data = await api(`days=${state.range}`);
    if (req !== state.periodReq) return;  // a newer range was picked meanwhile
    state.period = data;
    state.periodAt = Date.now();
    renderPeriod();
  }
  async function loadLive() {
    state.live = await api("live=1");
    renderKpis();
    renderMinutes();
  }
  async function refresh(which) {
    try {
      await (which === "live" ? loadLive() : Promise.all([loadLive(), loadPeriod()]));
      banner("");
      stamp();
    } catch (e) {
      if (e instanceof AuthError) return lock(t("stats.keyWrong"));
      banner(t("stats.retry"));
    }
  }

  function startTimers() {
    stopTimers();
    state.lastActive = Date.now();
    state.liveTimer = setInterval(() => {
      if (document.visibilityState === "visible" && Date.now() - state.lastActive < IDLE_STOP_MS) refresh("live");
    }, LIVE_EVERY_MS);
  }
  function stopTimers() { clearInterval(state.liveTimer); }
  // Any sign of life: if the page had gone idle, catch up right away (period numbers too when they are stale).
  function wake() {
    if (!state.key) return;
    const wasIdle = Date.now() - state.lastActive >= IDLE_STOP_MS;
    state.lastActive = Date.now();
    if (wasIdle) refresh(Date.now() - state.periodAt > PERIOD_STALE_MS ? "all" : "live");
  }
  ["pointermove", "pointerdown", "keydown", "touchstart"].forEach(ev => addEventListener(ev, wake, { passive: true }));

  // ---------- key screen <-> dashboard ----------
  function unlock() {
    $("gate").hidden = true;
    $("dash").hidden = false;
    $("forget").hidden = false;
    store.set("gfp.noTrack", "1");  // the owner's own visits are not counted in this browser
    buildGrid();
    renderKpis();
    startTimers();
  }
  function lock(message = "") {
    stopTimers();
    disposeCharts();
    state.key = null; state.period = null; state.live = null;
    store.del(KEY_STORE);
    $("dash").hidden = true;
    $("forget").hidden = true;
    $("gate").hidden = false;
    $("keyError").textContent = message;
    $("keyInput").value = "";
    $("keyInput").focus();
  }

  $("keyForm").addEventListener("submit", async e => {
    e.preventDefault();
    state.key = $("keyInput").value.trim();
    $("keyError").textContent = "";
    try {
      await api("live=1");  // cheap check that the key is right
    } catch (err) {
      state.key = null;
      $("keyError").textContent = err instanceof AuthError ? t("stats.keyWrong") : t("stats.retry");
      return;
    }
    store.set(KEY_STORE, state.key);
    $("keyInput").value = "";
    unlock();
    refresh("all");
  });
  $("forget").addEventListener("click", () => { store.del("gfp.noTrack"); lock(); });

  $("range").addEventListener("click", e => {
    const b = e.target.closest("button[data-n]");
    if (!b || Number(b.dataset.n) === state.range) return;
    state.range = Number(b.dataset.n);
    $("range").querySelectorAll("button").forEach(x => x.setAttribute("aria-checked", x === b));
    renderKpis();
    refresh("all");
  });

  $("langSeg").addEventListener("click", e => {
    const b = e.target.closest("button[data-key]");
    if (!b || b.dataset.key === lang) return;
    lang = b.dataset.key;
    try {  // shared with the site: other settings are kept as they are
      store.set(SETTINGS_KEY, JSON.stringify({ ...JSON.parse(store.get(SETTINGS_KEY) || "{}"), lang }));
    } catch { /* ignore a corrupt value */ }
    applyStatic();
    if (!$("dash").hidden) { buildGrid(); renderAll(); stamp(); }
  });

  addEventListener("resize", () => Object.entries(state.charts).forEach(([id, c]) => { if ($(`chart-${id}`)?.offsetWidth) c.resize(); }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !state.key) return;
    state.lastActive = Date.now();
    refresh(Date.now() - state.periodAt > PERIOD_STALE_MS ? "all" : "live");
  });

  // ---------- start ----------
  applyStatic();
  const saved = store.get(KEY_STORE);
  if (saved) {
    state.key = saved;
    unlock();
    refresh("all");
  }
})();
