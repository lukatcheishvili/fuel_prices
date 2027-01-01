# Decision Log

Chronological log of decisions and notable work, oldest first. **Append only**: never delete or rewrite old entries.
Since 2026-10-11 this file replaces the "Log" section at the bottom of `AGENT.md` (that section keeps the history before
this date). Rules and project state stay in `AGENT.md`.

- **2026-10-11**: Logging moved from `AGENT.md` to this file (user's rule). `AGENT.md` rules, `CLAUDE.md` and
  `.vercelignore` updated (this file is not published on the website).
- **2026-10-11**: Dependabot PRs #1 (`actions/checkout` 5.1.0 -> 7.0.1) and #2 (`actions/setup-python` 6.3.0 -> 7.0.0)
  reviewed: each changes one pinned line of `update-prices.yml`; the pinned commits match the release tags
  (3d3c42e... = v7.0.1, 5fda3b9... = v7.0.0); neither release affects `ref: main` or `python-version: 3.12`. User asked to
  update them. Merge was refused by the permission system, so the user runs the two `gh pr merge` commands.
- **2026-10-11**: Final quality check before calling the project finished. All pass: JS and Python syntax, `vercel.json`, manifest and
  workflow YAML valid; data files fresh (15:19 Tbilisi, five companies, prices 1-10 GEL); i18n parity (ka/ru miss only the
  intentional English-fallback card and tier names); no inline scripts or handlers; no secrets in tracked files; browser smoke
  test on georgia-fuel-prices.vercel.app in real Chrome at 1440 and 390 px (28 checks: podium height constant across the 5
  fuels, card/self-service exclusivity, en/ka/ru switching, charts drawn, tabs, no console or network errors).
- **2026-10-11**: Merged Dependabot PRs #1 (`actions/checkout` 7.0.1) and #2 (`actions/setup-python` 7.0.0) at the user's request
  (squash, branches deleted). A manual run (38141024554) on the new versions succeeded: prices, history and push all green.
  Annotations were the known ones: Wissol's history API times out from GitHub's runners (fallback keeps its series), and the
  notice that `ubuntu-latest` becomes Ubuntu 26 on 2026-10-19 (consider pinning `ubuntu-24.04`). Project declared finished.
- **2026-10-12**: Workflow run #70 failed because rompetrol.ge answered the GitHub runner with HTTP 403 (bot filter). By design the
  script kept Rompetrol's last good prices, the other four were committed, and the final step marked the run failed. Next run (#71)
  was fine. Not changed: 403 is still raised at once; option offered to retry 403 like 5xx. README: "georgiafuel.ge" is now a link.
- **2026-10-12**: Run #73 (scheduled, 12:00 UTC) failed the same way as #70: rompetrol.ge answered the GitHub runner with HTTP 403
  (Cloudflare; fine from other networks, 200 from the dev PC), the other four sources were fine and committed, and the final step marked the
  run red. Two fixes in `scripts/update_prices.py`: (1) `fetch()` retries 403 and 429 like 5xx/timeouts and sends Accept /
  Accept-Language headers; (2) a failing source only fails the run when its kept prices are older than `STALE_HOURS` = 24, otherwise
  it is a `::warning::` (the limit is a full day because the overnight gap between slots is 14 h). Chose this over changing the data
  source: nothing else publishes Rompetrol prices and the 403 is on their side. Added `scripts/test_update_prices.py` (retry,
  stale and exit-code checks, all pass). Not fixable from our side: if Cloudflare keeps blocking the runner for 24 h the run does go red.
- **2026-10-12**: Failure-email strategy (planned in Opus plan mode, then implemented). Reviewed all 7 failed runs of 75: #1 Wissol history
  timeout (fallback added 4 Oct), #5/#9/#60 push rejected by a concurrent push to main (`ref: main` + `pull --rebase`), #43 wissol.ge
  HTTP 500 (retries), #70/#73 rompetrol.ge 403 from Cloudflare (403/429 retried + 24 h staleness rule, commit dabdf2c). Every one was an
  outside hiccup or a race that turned into a red run although the site kept working. New finding: the history step took ~306 s of ~350 s per
  run because Wissol's archive never answers from GitHub (3 x 90 s). Changes: Wissol history gets one 20 s try (run ~6 min -> ~1 min);
  request timeout 60 -> 30 s; `::error::` names the stale source and its age; workflow pinned to `ubuntu-24.04` (ubuntu-latest becomes
  Ubuntu 26 on 19 Oct), step timeouts 6/4 min, job 10 min, 3-try `pull --rebase` + `push` loop. Not done on purpose: external scheduler or
  VM (user keeps the current stack; note GitHub's cron fires only ~2 of 8 slots a day, so with the laptop off the manual "Run workflow"
  button is the fallback), parallel fetching, a second Rompetrol source (none exists), auto-accepting >25% jumps, a CI test workflow.
  Tests: `scripts/test_update_prices.py` extended (all pass), push loop simulated (fails twice then works / always fails), YAML parsed.
- **2026-10-12**: Verified the failure-email changes on GitHub (run 38250499264, ubuntu-24.04): green, job 69 s (was ~350 s), "Refresh 5-year
  history" 27 s (was 306 s), Wissol fallback warning still shown, all five companies' history complete up to today. Failed runs so far: 7 of 76,
  none since the fixes. To watch over the next 24 h: `gh run list --workflow update-prices.yml` should show no new failure.
- **2026-10-12**: Vercel emailed "Production deployment failed" for the bot commit 190a22b (12:41 UTC): GitHub answered Vercel's repo fetch with
  403 "secondary rate limit". Cause: a burst of 3 pushes in 3 minutes (my verification run #76, its price commit, two of my doc/code pushes)
  after 4 other deploys that hour. No impact: the next deployment (a075f6a, 12:42) was READY and contains the same data. Normal operation is
  ~4 commits/day spread out, so no change made; if it recurs, use Redeploy in the Vercel dashboard. Option not taken: skip the commit when only
  `checkedAt` changed (would make the "updated HH:MM" on the site look stale).
- **2026-12-08**: Scraping and traffic questions. Asked how to stop people scraping the data: answer recorded in chat only (nothing changed;
  every file the page loads is public by nature, so options are only rate limits, ASN/UA blocks, `Sec-Fetch-Site` rules, BotID behind a
  function). The Vercel Analytics screenshot the user showed (18,774 visitors) was demo data: Web Analytics was never enabled, so there
  were no real traffic numbers at all. User chose **Option A: build our own** (planned in Opus plan mode, approved): `track.js` ->
  `api/collect.mjs` -> Upstash Redis (REST via plain `fetch`, no SDK) -> `api/stats.mjs` -> private `/stats` page protected by a secret key
  (user's choice), in en/ka/ru. Metrics: live now, tabs, daily visitors/views, referrers, countries, device, site language, fuel picks
  (user's list) plus 5 I proposed: new vs returning, busiest hours, scroll depth, time on page, feature use. Privacy by design: no
  cookie, no IP stored, per-day salted visitor hash, DNT/GPC respected, owner's browser excluded, footnote sentence in 3 languages.
  See "Visitor analytics" in AGENT.md for the full design and limits. Tests: `scripts/test_analytics.mjs` (15 checks) and a 31-check
  puppeteer run against `scripts/dev_server.mjs` (all pass): events, CSP, DNT, blocked endpoint, key screen, charts, en/ru/ka, 1440/390 px.
  Found on the way: puppeteer's `setUserAgent` does not apply to the beacon sent while a page unloads, so the bot filter dropped it (a test
  artifact, not a bug; fixed by passing `--user-agent` at launch). Not deployed: needs the Upstash store, two env vars, and the push
  (see "What Needs To Be Done"). ka/ru strings of the stats page reviewed by an Opus subagent.
- **2026-12-08**: Analytics pushed (cb43876) but Vercel did not deploy it: the commit status said "Deployment failed" with the link
  `invalid-route-source-pattern`, and no deployment record exists (the build never started; production kept serving the previous version,
  so nothing broke for visitors). Cause: my new `vercel.json` header rule used the source `/(stats|stats.html|api/(.*))`; Vercel parses
  `source` with path-to-regexp, which forbids nested capture groups ("Capturing groups are not allowed at 23", reproduced locally
  with path-to-regexp 6.3.0). Fix: three plain rules (`/stats`, `/stats.html`, `/api/:path*`); all five sources in the file now compile.
  Lesson (now a rule in AGENT.md "Visitor analytics"): validate every `vercel.json` source with path-to-regexp before pushing; I tested
  the code locally but not this config, because the Vercel CLI is not installed here and I assumed a plain regex group was fine.
- **2026-12-21**: **Scraping moved to AWS as a third trigger** (user: the laptop/Docker is rarely on; keep Airflow and the GitHub Action). Planned in
  Opus plan mode (approved): EventBridge Scheduler (08:10/11:10/15:10/18:10 Asia/Tbilisi) -> Lambda `fuel-prices-update` -> the same two scripts ->
  one GitHub commit through GraphQL `createCommitOnBranch`; code in `aws/` (lambda_function.py, build.py, README.md with every command). Free tier, $0.
  Done through the AWS CLI after `aws login --region eu-north-1` (the user's AWS project is pinned to Stockholm, not the planned Frankfurt; the
  org has service control policies, nothing we needed was denied). The user created the SSM parameter `fuel-prices_github-token` in the console
  (token never in chat); code and IAM policy use that name. E-mail for alerts and region live in git-ignored `aws/.env`; a search found no
  e-mail/account id in any trackable file; GitHub "keep my email private" + "block pushes that expose it" are on, so commits use the noreply address.
  Tests: handler run locally with GitHub faked, then on a throwaway branch `aws-test` (commit 1334ec8, 99 s, 127 MB), then on main (f016881; Vercel
  deployed). **Findings**: Rompetrol returns 403 to AWS (kept last good prices, warning only; Airflow/GitHub still read it); Wissol's history API
  times out from AWS like from GitHub (fallback). Alarm on `Errors` >= 1 -> SNS; the e-mail subscription still needs the user's confirmation click.
  Git Bash rewrote `/aws/...` log-group paths (fix: `MSYS_NO_PATHCONV=1`). Not done yet: alarm test mail, deleting `aws-test`.
- **2026-12-21**: AWS finished: the user confirmed the alert subscription and the test alarm mail arrived (alarm name, region and reason correct); branch `aws-test`
  deleted; the six `aws/` files (+ .gitignore/.vercelignore) committed locally as 645dc9f after a scan for e-mail/account id/tokens found nothing (not pushed; local main is
  behind origin). AGENT.md/DECISION.md edits stay uncommitted because they also hold earlier unfinished analytics notes. Open: check the first scheduled run (22 Dec 08:10).
- **2026-12-31**: **AWS first scheduled runs confirmed**: 40 `(Tbilisi, AWS)` commits between 22 and 31 Dec (08:11/11:11/15:11/18:11 daily), so the schedule fires by itself.
- **2026-12-31**: **Map tab: three design demos** (user request: new tab after Sources showing every station with its company logo/colour; demos first, then iterate). Planned in
  Opus plan mode (approved). Files in `map-demos/` (scratch, in `.vercelignore`, not committed): `build_data.py` -> `shared.js` (real OpenStreetMap stations, 487 after dedupe: Gulf 147,
  SOCAR 105, Wissol 100, Rompetrol 72, Lukoil 63; logos inlined), `common.js`, `page.css`, `demo1-classic.html` (Leaflet + marker clusters + Esri dark-gray raster), `demo2-vector-studio.html`
  (MapLibre 5.24.2 + OpenFreeMap restyled to the site tokens, GPU logo pins, side panel with networks filter / stations in view / station detail), `demo3-price-radar.html` (MapLibre tilted 3D,
  donut clusters by network share, price chips for the chosen fuel, cheapest network in red). **Findings**: CARTO's free dark raster tiles now return an "API KEY REQUIRED" watermark
  (HTTP 200, so a status check misses it) -> demo 1 uses Esri; MapLibre 6.x and leaflet.markercluster 2.x on cdnjs are ES-module only, so the demos use MapLibre 5.24.2 (UMD on cdnjs, fits the current
  CSP `script-src`) and markercluster 1.5.3. Real tab will need CSP additions (tiles host, `worker-src blob:`), SRI, a monthly station-snapshot job, and a nav that fits 4+ tabs at 390px (3 tabs + 2 icons
  already overflowed by 26px). Tested with puppeteer at 1440 and 390: no console errors, filters/popup/detail panel work. A separate research agent was started to add EV charging stations to the demos.
- **2026-12-31**: User asked for an **Electricity tab** (same structure as the fuel page, KPI cards per EV-charging provider with price per kWh) and for the nav to become Fuel (current dashboard) + Electricity.
  Waiting for the EV research agent (operators, tariffs, station data) before planning it.
- **2026-12-31**: **Map tab implemented from demo 2** (user: "actually implement the demo 2"; planned in Opus plan mode, approved). Built in a separate git worktree `.worktrees/ev` on branch `map-tab`
  (cut from origin/main, so the unfinished analytics edits in this folder are not mixed in). New: `map.js`, `data/stations.js`, `scripts/update_stations.py` (+ 19-check test), monthly workflow, `--map-*` tokens,
  CSP additions, `map` in the analytics TABS, i18n (en/ka/ru; ka/ru still to be reviewed by an Opus agent), nav tightened for three tabs, README. User's extras built in: price card on hover (touch: tap), recenter button in
  the zoom group, card never overlapped by other labels (DOM popup above the canvas). Tests: e2e under the real CSP (22 checks), nav sweep 13 widths x 3 languages, phone touch test, existing suites (analytics 15, prices, stations).
  Found on the way: dev server needed `map.js` allowlisted; MapLibre's own stylesheet (loaded later) restyled the attribution box white (fixed with a more specific selector); nav overflowed at <=430 px with a 3rd tab.
  Not pushed yet: next is the QA-agent loop, then a preview push, then the user's go-ahead to merge. Parallel EV-research agent finished: 374 EV stations, 11 operators, tariffs in `map-demos/` (see plan notes); EV layer and the
  Fuel/Electricity tabs are the next round.
- **2027-01-01**: **EV charging data now scraped** (`scripts/update_ev.py` -> `data/ev.js`, daily workflow `update-ev.yml`, 23 offline checks): 318 charging points (OSM + EV Power, martEV, E-Space, SOCAR public
  data), prices per kWh only from networks that publish them (EV Power, martEV, Electrify Georgia, Charger Plus). Numbers and fixed names only; a failing source keeps its previous data; red only after 14 days.
  New **Electricity tab** (`electric.js`) and charging pins on the map; "Dashboard" tab renamed **Fuel**. Scripts now send a generic client name (no repo/user name) to outside sites.
- **2027-01-01**: User: no folders outside the project without permission. The sibling worktrees were moved into `.worktrees/` (ev, pc; in `.git/info/exclude`) and the redundant `map-tab` one removed (all its commits are in `ev`).
  `fuel-price-reader/1.0`, so the PC job now sends it (`FUEL_PRICES_UA`, set in `pc_update.py`, read by `update_prices.py` and `build_history.py`; cloud runs unchanged). Publishing checked against a throwaway local repo.
- **2027-01-01**: Released to `main`: Map and Electricity tabs, daily EV data job, then the EV price history charts (548e3a1); live site checked, no errors.
  Removed the `.worktrees` folder and the merged branch `ev`; kept the local branch `pc-update` (PC price reader, not installed).
