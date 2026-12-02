# Tailwatch — Live Solana New-Token Radar & Rug-Risk Scanner

**Solana Long Tail hackathon (Superteam × CoinGecko) · Analytics track.**
Submit by 15 Dec 23:59 UTC (16 Dec 06:59 WIB).

**Live:** https://claracare101-prog.github.io/tailwatch/

A live feed of newly minted Solana tokens, each with a **transparent,
factor-by-factor risk score** — mint/freeze authority, honeypot flag, LP lock,
top-holder concentration, dev holding, liquidity, age, CoinGecko trust score.
Watchlist + in-tab price/volume alerts. Read-only: no wallet, no signup, no
backend, no funds move through this app.

## Why this, not another price dashboard

Every analytics entry will be a screener. Traders getting rugged is the real,
painful problem on Solana's long tail — and the brief's core line is "tokens
minted seconds ago". Tailwatch streams those tokens live and answers, in 30
seconds on camera, "should I touch this one?" — with every point of the score
shown, not a black box.

## Data — CoinGecko API, keyless

All data comes from the keyless GeckoTerminal API (`api.geckoterminal.com`).
**No API key exists anywhere in this repo** — by design; a leaked key is a
disqualification.

| Need | Endpoint |
| --- | --- |
| Live feed | `GET /networks/solana/new_pools?page=N&include=base_token` (pages 1–2, polled every 30s) |
| Pool detail | `GET /networks/solana/pools/{address}?include=base_token` |
| Risk fields | `GET /networks/solana/tokens/{address}/info` (mint/freeze authority, honeypot, dev holding, holder distribution, gt_score, launchpad) |
| Chart | `GET /networks/solana/pools/{address}/ohlcv/{minute,hour,day}` — verified keyless |
| Alert poll | `GET /networks/solana/tokens/multi/{up to 30 addresses}` — one batched call per 30s poll |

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

**Unknowns are honest:** LP lock is null on some DEXes (Meteora) and
seconds-old pools; holder distribution is null for minutes-old tokens. Those
display as "unknown" and score **0 points** — never faked, never silently
counted as bad. The feed's "Quick" badge uses pool data only (LP lock,
liquidity, age, max 33); the detail panel shows the full 9-factor score.

## Features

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
  history + optional browser notifications. **Honest scope: no push, no
  server — alerts fire only while this tab is open**, and the UI says so.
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
build, no backend, no wallet, no signup.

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

## Known gaps / limitations

- Top-holder concentration is unknowable for minutes-old tokens (CoinGecko
  publishes no distribution yet) — shown as unknown, not estimated.
- LP-lock is null on Meteora pools — shown as unknown.
- Top-holders endpoint (`/tokens/{addr}/top_holders`) is key-gated (401
  keyless); the free Analyst plan may unlock it — not verified, registration
  is a separate step.
- Alerts are in-tab only (no push without a backend); watchlist lives in one
  browser's localStorage.
- Chart candles for a seconds-old token may be a single flat line — that is
  the real data, not a bug.
