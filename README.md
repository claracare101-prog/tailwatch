# Tailwatch — Live Solana New-Token Radar & Rug-Risk Scanner

**Solana Long Tail hackathon (Superteam × CoinGecko) · Analytics track.**
Submit by 15 Dec 23:59 UTC (16 Dec 06:59 WIB).

**Live:** https://claracare101-prog.github.io/tailwatch/

A live feed of new Solana pools, each with a **transparent,
factor-by-factor risk score** — mint/freeze authority, honeypot flag, LP lock,
top-holder concentration, dev holding, liquidity, age, CoinGecko trust score.
Watchlist + in-tab price/volume alerts. Wallet connect is optional and
read-only: it scopes the watchlist to the connected wallet, never asks for a
signature, never sends a transaction. No signup, and no funds move
through this app.

## Does the score work? — mini backtest (3 Dec 2026)

When we shipped the score, nobody — us included — knew whether it
measured anything. So on 3 Dec we scored two slices of pools the same
day they were pulled and wrote down what came back, including the parts
that did NOT validate the score. Method, script and
raw data: [`docs/backtest/`](docs/backtest/) (`backtest.py` +
`results.json`, n = 60).

**What we did.** Two slices, same day (3 Dec 2026):
- **New** (n = 40): fresh pools from GeckoTerminal `new_pools` pages 1–5,
  ages 2–11 minutes. Fate = drawdown from the highest high after the
  launch candle to the last close (5m candles); the launch candle is
  skipped because its high is the launch spike every pump.fun token
  draws down ~90% from.
- **Trending** (n = 20): `trending_pools`, ages 8 hours–684 days. Fate =
  24h price change from the pool attributes.
- Two scores per pool: the **static** score (mint 20 + freeze 15 +
  honeypot 25 + LP lock 15 + holders 20 + dev 15 = max 110 — factors
  that do not move when the price crashes, so a correlation would not be
  circular) and the **full** 9-factor score (adds liquidity, age,
  gt_score — partly circular, reported for comparison only).

**What we found.**
| Slice | n | Score range | Fate |
| --- | --- | --- | --- |
| New (2–11 min old) | 40 | static 0–15 (all Low); full 11–33 (38 Low, 2 Moderate) | 0/40 have a fate yet (1–2 candles) |
| Trending (8h–684d) | 20 | static 0–20 (all Low); full 0–15 (all Low) | h24 median +7.3% (range −85% to +1,192%); 0/20 collapsed ≤ −90% |

**What those 60 pools told us.**
1. **The classic rug factors are absent at birth in today's long tail:
   0 of 60 pools had an active mint authority, an active freeze
   authority, or a honeypot flag.** Pump.fun standardises revoked
   authorities, so the score's big-ticket factors (60 of 110 static
   points) never fire. In practice the score runs on LP lock, holders,
   dev holding, liquidity, age and gt_score — and for a minutes-old
   token the operative signal is the **Inconclusive** verdict, not the
   number. That is why the panel says "too new to call" instead of
   showing a reassuring Low.
2. **Same-day validation is impossible for fresh pools** — they have no
   price history yet — and the trending slice contains only survivors
   (all Low, median h24 +7.3%). There were **zero Moderate/High scorers
   in either slice, so the High band is unvalidated by this test.**
   We do not claim otherwise.
3. **The test is reproducible and extendable:** re-running
   `docs/backtest/backtest.py` re-scores the same 40 new pools — in 7
   days their fate data will exist, and the table above can be completed
   instead of re-argued. (An earlier design, pools aged 24–72h, was
   first abandoned as unreachable from this environment: new pools arrive at
   >400/hour, so 24h back is ~500 `new_pools` pages, and the shared
   egress IP 429s so often that one page could take >80s. The curl-based
   fetcher in the script is the fix for a urllib `IncompleteRead`
   failure found while running it. It later became reachable — see the
   Analyst-plan update below.)

**Update — trending extension, same day (n = 146).** The aged slice
(24–72h pools) turned out to be unreachable on the free plan:
`new_pools` pagination caps at page 10 (401, "exceeds the allowed max
number for page (10). Upgrade to Analyst plan"), so the largest sample
the free plan allows is the trending list. We scored all of
`trending_pools` pages 1–10 (n = 146, every pool with an h24 fate,
same verbatim scoring as the v2 script — a draft with simplified
weights was caught and fixed before any number was published):

| Static band | n | Median h24 | Collapsed (≤ −90%) |
| --- | --- | --- | --- |
| Low | 126 | −11.2% | 2 |
| Moderate | 15 | −12.7% | 0 |
| High | 5 | −7.5% | 0 |

Spearman(static score, h24) = **0.00**, Spearman(full score, h24) =
**−0.07** (n = 146). Mint authority active in 18/146, freeze active
in 7/146, honeypot in 0/146. The 5 High scorers are old, established
tokens (SPCXx, JLP, EURC, HONEY, GEOD — 72–1,078 days old, mint and
freeze active *by design*).

**Reading the trending table.** The score does **not** predict 24h
returns — and it is not designed to: h24 is dominated by market
direction, while the score screens for rug *mechanics* (can the dev
mint, freeze, honeypot, dump). The right fate for it is a catastrophic
event (collapse, honeypot, freeze) — and those are too rare among
trending survivors to validate (2/146 collapsed, both Low). Two
conclusions stand: (1) the bands separate structurally on the factors
(the High band exists and is populated, by legitimate old tokens);
(2) **High ≠ rug** — it means the issuer retains control, which is
expected for a stablecoin and a red flag for a 2-minute-old pump
token. That is why the score is always shown with its factors, and
why a fresh token reads Inconclusive instead of a number. Total
pools scored across both runs: **206**.

**Factor hunt (same n = 146).** We also checked whether any single
factor predicts h24: Spearman(age, h24) = 0.11; median h24 by age
bucket is +42.5% (<24h, n = 13), −33.5% (1–7d, n = 19, both
collapses), −25.1% (7–30d, n = 11), −10.8% (>30d, n = 103);
mint-active vs not −11.2% vs −11.8%; freeze-active vs not −4.2% vs
−12.0%. Nothing here is a signal — the <24h bucket looks best only
because a <24h token reaches the trending list *by* pumping (survivor
bias), and the active-authority splits are within noise. No predictive
signal was added to the score on this basis; adding one would be
fitting noise.

**Update — aged slice via the CoinGecko Analyst plan, same day (n = 150).**
The hackathon Analyst API key arrived by email the same evening (3 Dec
21:31 WIB; Pro API, access until 31 Dec 2026) and unlocked what the
free plan blocks: `new_pools` pages past 10 (verified 200 on page 11,
which returns 401 keyless) and the `top_holders` endpoint (401 keyless,
200 with the key). At that point the key was used **only** from an environment
variable by the offline validation scripts — it is not in the repo, not
in the front-end code, and the app itself stayed keyless (CoinGecko's own
warning: a leaked key takes the entry out of the running). Script +
raw data: `docs/backtest/backtest_aged.py` + `results-aged.json`.

**Update — Analyst plan is live in the app via a keyless proxy (4 Dec).**
The same key also serves the app through a Cloudflare Worker (free
tier, $0), deployed at
https://tailwatch-cg-proxy.claracare101.workers.dev — its `/health`
route reports `analyst: true` and `llm: true`. `tailwatch/worker/`
holds the key as a Worker secret and exposes `/top-holders`,
`/new-pools` (pages past 10) and `/analyst` (see "AI Analyst" below)
as read-only routes. The live build is made with
`VITE_ANALYST_PROXY` pointing at that Worker, so the detail panel
shows live top-10 holders and the Aged 24–72h tab pages through it;
a build made without the variable falls back to the keyless
distribution row, unchanged. The key never reaches the browser.
(Before deploy, the Worker logic was verified against the real Pro
API — health, top-holders, page-2600 new_pools all 200.)

Method: binary-search `new_pools` pages for the 24h boundary (creation
runs ~30 pools/min, so 24h back is ~page 2,600), then score 150
consecutive pools, same verbatim scoring, fate = h24 % change +
collapsed (≤ −90%). One correction to the label: at ~30 pools/min,
150 consecutive pools span only ~5 minutes of creation time, so this
slice is **~24h old (24.0–24.2h), not 24–72h** — the genuine 24–72h
spread was sampled separately (`backtest_aged_strat.py` +
`results-aged-strat.json`, 30 pools at each of 24/36/48/60/72h,
n = 122): the 24h stratum replicates the direction weakly (median h24
−6.9%, Spearman(full, h24) = −0.10, n = 30 — the n = 150 slice above
is the reliable estimate), but at 36h and beyond the fate metric itself
dies — h24 is exactly 0.0 for 90 of 92 pools at 36–72h, and a direct
check shows why: volume_h24 = 0 and zero transactions in 24h. Pools
that do not trend are dead within about a day; their price is frozen,
so no return-based validation is possible there (the 72h stratum
stopped at n = 2 because page 7,525 returned empty — a deep-pagination
cap is suspected). The pooled Spearman across strata (+0.34) is
meaningless with 75% tied fate and is not claimed as a signal. Two
things survive the stratification: (1) the ~24h window is the only
age where validation works, which is exactly the window the score is
built for — by 36h a token is either alive-and-trending or dead; and
(2) the Analyst endpoint agrees with the free holder field wherever
both exist (112/112 within 1 point, median absolute difference 0.0),
while filling gaps where the free field is null.

| Full band | n | Median h24 | Collapsed (≤ −90%) |
| --- | --- | --- | --- |
| Low | 57 | −0.2% | 12 (21.1%) |
| Moderate | 93 | −18.1% | 16 (17.2%) |
| High | 0 | — | — |

Spearman(static score, h24) = **−0.06**, Spearman(full score, h24) =
**−0.28** (n = 150, all with a fate). Mint authority active in 0/150,
freeze active in 0/150, honeypot in 0/150. Overall 28/150 collapsed
(18.7%) — collapses are common at this age, unlike among trending
survivors (2/146). The Analyst `top_holders` endpoint populated for
104/150 tokens; where both exist its top-10 sum agrees with the free
`holders.distribution_percentage.top_10` (spot-checked: 100.0 vs 100.0
on a 1-holder token; 92.52 vs 92.5208 on another) — the endpoint's
addition is per-holder identity/labels (e.g. which wallet is the LP),
not a different concentration number, and it fills gaps where the free
field is null (one token: free null, endpoint 100.0). Top-10
concentration at this age is extreme: 87 of the 104 populated tokens
sit at ~100%.

**At ~24 hours, the picture splits.** Two things, in opposite directions.
(1) The full score **does** separate 24h returns at this age — Low
pools held roughly flat (median −0.2%) while Moderate pools fell a
median −18.1%, Spearman −0.28 — the first non-noise separation in any
slice (trending was 0.00/−0.07). That is a real, if modest, signal,
and it comes from the operative factors at this age (LP lock, holders,
dev, liquidity), since mint/freeze/honeypot are all zero here.
(2) The score does **not** separate collapse risk: 21.1% of Low pools
collapsed vs 17.2% of Moderate — statistically the same. A Low band at
24h old is not a safety verdict; a fifth of them still went to ~zero
within a day. Both findings stay in the open: the median-return
separation is the score's best validation so far, and the collapse
non-separation is its sharpest limit. Total pools scored across all
runs: **478** (60 + 146 + 150 + 122).

**Prospective cohort — pre-registered, verdict not yet in (12 Dec 2026).**
The retrospective slices above can be accused of picking the age window
after seeing the data, so on 4 Dec — before any cohort data existed — we
froze a prospective test: enroll Solana pools at first sight (age < 60
min, arrival order only, no score filtering), score them with the model
exactly as shipped, and measure the 24h return (Y1) against a bar written
down in advance: Spearman(full score, Y1) ≤ −0.15 **and** median
Y1(Low) − median Y1(Moderate) ≥ +10 pp, at n = 150 complete outcomes.
Wave 1 enrolled 150 pools (141 Low, 9 Moderate, 0 High/Extreme — fresh
pools score low, as the design predicted; with fewer than 20 non-Low
pools the pre-registered edge case applies and the Spearman bar alone
decides, the median-gap test being underpowered). At the first scheduled
unblinding (12 Dec 00:00 UTC) the analyzer refused to issue a verdict:
only **145 of 150 outcomes are complete**. Five pools have no candle at
or before enrollment, so their baseline price does not exist; the design
records those as `baseline_missing` with Y1 null — never fabricated as
−100%, never counted toward n. No band-wise outcome statistic has been
computed on the 145; peeking at an underpowered sample and then topping
up would contaminate the test. Per the pre-registered stop rule, a top-up
wave of exactly the shortfall (5 pools, count only, same arrival-order
selection) was enrolled on 12 Dec — two days ahead of the design's 14 Dec
buffer date, disclosed here rather than silently drifted. Their outcomes
land 13 Dec; the analyzer will issue the GO/NO-GO verdict only at 150
complete pairs, before the 15 Dec 12:00 UTC analysis freeze, and the
result will be published here either way. Until then the status is
exactly this: retrospective separation −0.28 (above), prospective
verdict pending.

## AI Analyst — the LLM reads the live feed (NEW, 7 Dec 2026, built for SLAY HACKS 2026)

New tab **AI Analyst ✦** + a per-token **"Ask the AI Analyst"** button in the detail panel.

- **What it does.** A real language model (free tier, $0 — DeepSeek V4 Flash first, with
  fallbacks below) reads the live data the app already holds — the 30 newest pools (price, liquidity,
  volume, price moves, quick risk) for the cohort brief, or one token's full 9-factor
  score for the per-token brief — and writes a research brief plus anomaly flags.
- **How it runs.** The browser sends a compact snapshot to the Tailwatch proxy Worker
  (`POST /analyst`, `tailwatch/worker/worker.ts`); the Worker calls the LLM server-side
  with each provider's key held as a Worker secret. **No LLM key ever reaches the browser.**
- **Verifiable, not a black box.** The model must answer in strict JSON and every flag
  must cite evidence (exact values copied from the input snapshot, from a fixed key list).
  The Worker drops any flag whose evidence does not match the snapshot (numbers are
  compared with a purely relative 5% tolerance — no absolute floor, so a claimed $0.009
  can never "match" an actual $0.00000001), and drops any flag left with fewer than two
  surviving evidence fields. It also checks the numbers in the flag's own prose: every
  number in the title/claim must match a cited evidence value (timeframe constants like
  "5-minute" exempt) — so a claim of "11k volume" is dropped when the evidence says
  volume is $1,082. The app re-checks every surviving flag a second time
  against the exact data the model was given — each flag carries a "✓ cited values match
  the data sent" badge, or is labelled "could not verify — data moved on". The badge
  means the cited VALUES match, not that the model's reasoning is verified — the brief
  prose is not mechanically checked, and the copy says so. A flag is a reason to look
  closer, not a verdict; a token with no flag is not safe. The brief always ends with
  what it does NOT prove.
- **Failure is shown, not papered over.** If every LLM call fails, the UI says so — no brief is
  ever faked in its place, and the error names each model that failed. The Worker walks a
  chain of five models on three independent free-tier providers (Vaaya DeepSeek V4 Flash →
  Vaaya gpt-oss-120b → EdgeOne DeepSeek V4.1 Flash → Runcrate gpt-oss-120b → Runcrate
  GLM-5.3-Flash), retrying each model once on a transient failure, inside a 60-second
  deadline; the brief names the model that actually wrote it. That chain exists because
  the previous two-model, single-provider setup died on 12 Dec 2026 when that provider
  switched its free tier off (18/18 attempts returned 503 while `/health` still reported
  the LLM configured) — one provider going dark no longer kills the feature. If the proxy
  URL was not set at build time, the tab says the Analyst is not configured instead of
  pretending to work. The live build sets it, pointing at the deployed Worker above.

## Screenshots

Live data, captured headless from the production site on 12 Dec 2026.
The AI Analyst shots are fresh from the same day, after the provider
chain fix described above (the 7 Dec shots they replace were kept only
while the old single-provider chain was returning 503s):

| Live feed — 40 newest pools, quick risk per row | Aged 24–72h — yesterday's pools, survivors first |
| --- | --- |
| ![Live feed](docs/screenshots/feed.jpg) | ![Aged 24–72h tab](docs/screenshots/aged.jpg) |

| Watchlist — 3 watched pools, alert history, how alerts work | Risk panel — 9 factors, confidence gate, unknowns shown as unknown |
| --- | --- |
| ![Watchlist](docs/screenshots/watchlist.jpg) | ![Risk panel](docs/screenshots/risk-panel.jpg) |

| AI Analyst — cohort brief + verified flags (12 Dec) | AI Analyst — per-token brief (12 Dec) |
| --- | --- |
| ![AI Analyst brief](docs/screenshots/analyst-brief.jpg) | ![AI Analyst per-token](docs/screenshots/analyst-token.jpg) |

| Price chart — $3.68e-7 token, axis in exponential form | On-chain check — mint/freeze read straight from the mint account |
| --- | --- |
| ![Price chart, tiny-price token](docs/screenshots/chart.jpg) | ![On-chain check](docs/screenshots/onchain.jpg) |

Demo video (2:01, v3): https://youtu.be/9SfcSMOzpaY

## How Solana is used

Tailwatch is a Solana-native analytics tool — it cannot exist without Solana
on-chain data, and it reads that data two independent ways:

1. **CoinGecko onchain indexer (GeckoTerminal)** — the live feed of new
   pools, pool stats, token info (mint/freeze authority, honeypot flag, dev
   holding, holder distribution, gt_score) and OHLCV candles, all from
   `api.geckoterminal.com` (keyless). This is the "CoinGecko data at work"
   the Analytics track asks for.
2. **Direct Solana RPC cross-check** (`src/lib/solana.ts`) — the token
   detail panel reads the mint account itself via `getAccountInfo`
   (api.mainnet-beta.solana.com, fallback solana-rpc.publicnode.com) and
   parses the SPL mint layout (mint authority = COption u32 at offset 0,
   freeze authority = COption u32 at offset 46; same first 82 bytes for
   SPL Token and Token-2022) to show a **"Verified on-chain ✓"** badge
   when the chain agrees with the indexer, both values side by side when they
   disagree, and "RPC unavailable — GeckoTerminal data only" when no RPC
   can be reached. Read-only: no wallet, no signing, no funds, no program
   of ours on-chain — the check is the product's second, independent
   source of truth for the two authorities that matter most in a rug. A
   wallet can also be connected (header, Phantom) — read-only: it only
   scopes the watchlist/alerts to that wallet, in this browser. No signing,
   no transaction, no funds.

What Solana is NOT used for: there is no transaction and no
on-chain program — Tailwatch is a read-only scanner, not a trading terminal.

## Why this, not another price dashboard

Every analytics entry will be a screener. Traders getting rugged is the real,
painful problem on Solana's long tail — and the brief's core line is "tokens
minted seconds ago". Tailwatch streams those tokens live and answers, in 30
seconds on camera, "should I touch this one?" — with every point of the score
shown, not a black box.

## Data — CoinGecko API, keyless

The live feed, risk fields, chart and alerts come from the keyless
GeckoTerminal API (`api.geckoterminal.com`). Two features need the CoinGecko
Analyst plan — live top-holders and the aged 24–72h slice — and those go
through a small proxy Worker that holds the key server-side; the browser
only ever sees the Worker URL. **No API key exists anywhere in this repo**
— by design; a leaked key is a disqualification.

| Need | Endpoint |
| --- | --- |
| Live feed | `GET /networks/solana/new_pools?page=N&include=base_token` (pages 1–2, polled every 30s) |
| Pool detail | `GET /networks/solana/pools/{address}?include=base_token` |
| Risk fields | `GET /networks/solana/tokens/{address}/info` (mint/freeze authority, honeypot, dev holding, holder distribution, gt_score, launchpad) |
| Chart | `GET /networks/solana/pools/{address}/ohlcv/{minute,hour,day}` — verified keyless |
| Alert poll | `GET /networks/solana/tokens/multi/{up to 30 addresses}` — one batched call per 30s poll |
| Aged 24–72h slice | Worker `GET /new-pools?page=N` → Analyst `new_pools` pages ~3,000–9,000 (keyless stops at page 10); the app probes pages and scales by actual pool age, so the slice lands on target as launch rates drift |
| Live top-holders | Worker `GET /top-holders?address=` → Analyst `top_holders` |

Rate budget: ~30 req/min assumed. All calls go through a single queue in
`src/lib/gecko.ts` (≥ 2s apart); token info is cached 5 min per address.

**Attribution:** "Data by CoinGecko API" appears on every data screen
(header, feed, detail, watchlist, How-it-works, footer).

## The risk score (0–100, higher = riskier)

Weights, in the open — also printed in the app under "How the score works":

| Factor | Points |
| --- | --- |
| Mint authority still active | +20 |
| Freeze authority still active | +15 |
| Honeypot flag | +25 |
| LP locked < 50% / 50–90% / ≥ 90% | +15 / +8 / 0 |
| Top-10 holders > 60% / 40–60% / 20–40% / < 20% | +20 / +15 / +8 / 0 |
| Dev holding > 20% / 5–20% / < 5% / 0% | +15 / +10 / +5 / 0 |
| Liquidity < $1K / $1–10K / $10–50K / ≥ $50K | +12 / +10 / +5 / 0 |
| Pool age < 1h / 1–24h / > 24h | +6 / +3 / 0 |
| CoinGecko trust score (gt_score) ≥ 50 | −5 (bonus only) |

Bands: 0–24 Low · 25–49 Moderate · 50–74 High · 75–100 Extreme.

**Unknowns stay unknown:** LP lock is null on some DEXes (Meteora) and
seconds-old pools; holder distribution is null for minutes-old tokens. Those
display as "unknown" and score **0 points** — never faked, never silently
counted as bad. The feed's "Quick" badge uses pool data only (LP lock,
liquidity, age, max 33); the detail panel shows the full 9-factor score.

## Features

- **AI Analyst** — a real LLM (DeepSeek V4 Flash first, four fallbacks behind it,
  via the Tailwatch proxy Worker, keys server-side) reads the live feed and writes
  a verifiable research brief + anomaly
  flags; per-token briefs in the detail panel. See "AI Analyst" above.
- **Aged 24–72h** — pools a day to three days old, paged in through the
  Analyst proxy (the keyless feed only reaches the newest minutes). Shows
  how many of the slice traded in the last hour, filters to survivors,
  same quick score as the feed, one-click watch. If the proxy is down the
  tab says so and the rest of the app keeps working keyless.
- **Live feed** — newest Solana pools first, auto-refresh 30s; name/symbol,
  age, price, liquidity, 24h volume, 5m/1h change, quick-risk badge; search,
  min-liquidity / min-volume / risk-band filters, sort (newest, volume,
  liquidity, 1h gainers).
- **Token detail** — price/liquidity/volume/FDV/market-cap stats, OHLCV chart
  (lightweight-charts, 1m/5m/1h/1d), full risk panel, token info (holders,
  dev wallet, launchpad graduation, socials), links out to GeckoTerminal and
  Solscan.
- **Watchlist** — localStorage only; add/remove from the detail panel.
- **Alerts** — price-above / price-below / 24h-volume thresholds per watched
  token, checked every 30s by one batched call. In-tab banners + alert
  history + optional browser notifications. **No push server sits
  behind them — alerts fire only while this tab is open**, and the UI says so.
- **How the score works** — weights, unknown-policy, data sources and
  limitations, in the product itself.

## Run it

```bash
npm install
npm run dev      # local dev
npm run build    # tsc + vite build -> dist/ (static, deploy anywhere)
npm run preview  # serve the production build locally
```

## Stack

Vite + React 18 + TypeScript + Tailwind 3 + lightweight-charts v5. Static
front-end build; the only server piece is the proxy Worker above.
No signup. Wallet connect is optional, read-only, and
uses the injected provider directly (window.solana) — no wallet-adapter
dependency, no signing, no transactions.

## Verification (3 Dec 2026)

- `npm run build` clean.
- Served `dist/` locally and drove it with a headless Chromium (Patchright):
  feed rendered **30 live pools** (newest "just now", real prices/liquidity/
  volume), token detail showed the full 9-factor panel (e.g. blueyes: 16 Low —
  mint/freeze Revoked, dev holding 0%, LP/holders unknown), chart rendered
  from real OHLCV, watchlist add worked (count 0 → 1). Zero page errors.
- OHLCV verified keyless before building; if it ever returns nothing for a
  brand-new pool, the chart panel says "No candles yet" instead of inventing
  data.

## Verification — fix round 2 (3 Dec 2026, jury fixes 1–5)

- `npm run build` clean (tsc + vite, 0 errors).
- SPL mint layout verified live against 5 real mints via RPC: BONK
  (SPL Token, 82 bytes) + 4 fresh pump.fun tokens (Token-2022, 379–412
  bytes) — mint authority COption u32 at offset 0, freeze authority at
  offset 46; all 5 parse as revoked/revoked and match GeckoTerminal's
  `mint_authority`/`freeze_authority` exactly. `fetchMintAuthorities`
  unit-tested end-to-end (BONK + fresh pump token + non-mint account).
- `computeRisk` unit-tested: fresh token (LP + holders unknown) →
  inconclusive true, knownFactors 7/9; established token → 9/9 known,
  inconclusive false.
- Headless Chromium against the production build: feed 21–40 live pools;
  detail panel shows **"Score based on X/9 factors"** and
  **"Inconclusive — too new to call"** on fresh tokens (verified on
  screenshots: 21/100, 6/9 factors, LP + holders unknown);
  **"Verified on-chain ✓"** badge with chain values matching CoinGecko
  (fallback to publicnode RPC when mainnet-beta 403s in the sandbox);
  chart renders at the real price level with adaptive precision; outlier
  display filter verified on real data (GLOVA single candle: high
  1.8e-06 vs median close 2.0e-09 — wild tick hidden, fallback keeps the
  candle). Screenshots in `docs/screenshots/` (feed, chart, risk panel,
  on-chain check) are the actual renders from this run.
- Note: the sandbox's shared egress IP is rate-limited by GeckoTerminal
  at times (429 → CORS error in the browser console, feed page 2 / token
  info fail while page 1 still renders). This is a VM-egress artifact,
  not an app bug: the app falls back in the open (pool-data-only score,
  "Risk factors unavailable", unknown fields) and real users on their own
  IPs are unaffected. The on-chain RPC fallback (mainnet-beta →
  publicnode) exists for the same reason.

## Known gaps / limitations

- Top-holder concentration is unknowable for minutes-old tokens (CoinGecko
  publishes no distribution yet) — shown as unknown, not estimated, and
  the panel now says so with a confidence count ("Score based on X/9
  factors") plus an "Inconclusive — too new to call" verdict when LP lock
  and holder data are both missing.
- LP-lock is null on Meteora pools — shown as unknown.
- Top-holders endpoint (`/tokens/{addr}/top_holders`) is Analyst-gated
  (401 keyless, 200 with the key — verified 3 Dec in the aged backtest).
  The live app reads it through the deployed Cloudflare Worker proxy
  (`tailwatch/worker/`, key server-side; the live build sets
  `VITE_ANALYST_PROXY` to it). A build without that variable falls back
  to the keyless distribution row.
- Alerts are in-tab only (no push without a push server); watchlist lives in one
  browser's localStorage.
- Chart candles for a seconds-old token may be a single flat line — that is
  the real data, not a bug. Wild ticks (high >100× or low <1/100× the median
  close) are hidden from the chart display only (count shown under the
  chart); the underlying data is unchanged. Prices below $0.0001 are plotted
  scaled (median close normalised into [1, 10)) with the axis formatted back
  to exponential form — the chart library's built-in formatter at the
  precision a $2.62e-8 token needs prints labels like 0.6000000000000,
  which is how the axis broke live on 12 Dec 2026 before this fix.
- The on-chain RPC check depends on public RPCs: if both are unreachable
  the panel says "RPC unavailable" instead of showing a badge it could not
  verify. In the sandbox, api.mainnet-beta.solana.com intermittently 403s
  from the browser and the publicnode fallback carries the check.
