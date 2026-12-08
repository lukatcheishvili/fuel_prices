// Anonymous visit counting (receiver: api/collect.mjs, numbers: /stats). No cookies, no IP or ID kept in the browser.
// Does nothing for visitors who send "Do Not Track" / Global Privacy Control, for the owner (set by stats.js), or on file://.
// Never throws: counting must not be able to break the page.
(() => {
  try {
    const store = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch { return null; } };
    if (navigator.doNotTrack === "1" || navigator.globalPrivacyControl === true || store("gfp.noTrack") === "1" || location.protocol === "file:") {
      window.gfpTrack = () => {};
      return;
    }

    const ENDPOINT = "/api/collect";
    const send = obj => {
      try {
        const body = JSON.stringify(obj);
        // text/plain keeps it a "simple" request (no CORS preflight); the server parses the JSON itself
        if (navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "text/plain" }))) return;
        fetch(ENDPOINT, { method: "POST", body, keepalive: true }).catch(() => {});
      } catch { /* ignore */ }
    };
    // gfpTrack("tab", "sources"), gfpTrack("fuel", "petrol"), gfpTrack("feat", "card_hero")
    window.gfpTrack = (type, value) => send({ t: type, [type]: value });

    // ---- the page view ----
    const savedLang = (() => { try { return JSON.parse(store("gfp.settings.v1") || "null")?.lang; } catch { return null; } })();
    const device = matchMedia("(pointer: coarse)").matches
      ? (Math.min(screen.width, screen.height) >= 768 ? "tablet" : "phone") : "desktop";
    const referrerHost = (() => {
      try {
        const h = new URL(document.referrer).hostname.toLowerCase().replace(/^www\./, "");
        return h === location.hostname.replace(/^www\./, "") ? "" : h;  // our own pages count as "direct"
      } catch { return ""; }
    })();
    const firstVisit = store("gfp.seen") === null;
    if (firstVisit) store("gfp.seen", "1");

    send({
      t: "view", tab: "dashboard", dev: device, lang: ["en", "ka", "ru"].includes(savedLang) ? savedLang : "en",
      ref: referrerHost, nu: firstVisit ? 1 : 0,
      sa: matchMedia("(display-mode: standalone)").matches || navigator.standalone ? 1 : 0,
    });

    // ---- "live now": a beat every minute while the page is visible (stops after 30 minutes) ----
    let beats = 0;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") send({ t: "beat" });
      if (++beats >= 30) clearInterval(timer);
    }, 60e3);

    // ---- how far down the Dashboard people get ----
    let depth = 1;  // the first section (the diesel podium) is on screen from the start
    const sections = [...document.querySelectorAll("#tab-dashboard > section")];
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver(entries => {
        for (const e of entries) if (e.isIntersecting) depth = Math.max(depth, Math.min(5, sections.indexOf(e.target) + 1));
      }, { threshold: 0.1 });
      sections.forEach(s => io.observe(s));
    }

    // ---- time on the page: visible seconds, reported once when the visitor first leaves or hides the page ----
    let visibleMs = 0, since = document.visibilityState === "visible" ? performance.now() : null, ended = false;
    const end = () => {
      if (ended) return;
      if (since !== null) visibleMs += performance.now() - since;
      ended = true;
      send({ t: "end", n: depth, s: Math.round(visibleMs / 1000) });
    };
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") end();
      else if (!ended) since = performance.now();
    });
    addEventListener("pagehide", end);
  } catch {
    window.gfpTrack = window.gfpTrack || (() => {});
  }
})();
