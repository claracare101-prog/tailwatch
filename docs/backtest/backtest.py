#!/usr/bin/env python3
"""Tailwatch mini backtest: does the risk score predict collapse?

Question: for fresh Solana pools, does the Tailwatch risk score predict
how far the price falls after launch?

Why this design (and what changed):
- v1 (pools aged 24-72h) is UNREACHABLE from this VM: new pools arrive
  at >400/hour, so 24h back is ~500 new_pools pages, and the shared
  egress IP 429s so often that one page can take >80s. Abandoned, not
  silently dropped.
- v2 fixes two further flaws found while running: (a) resume treated
  "some pools saved" as "phase 1 done" and sampled only page 1 — fixed
  with an explicit phase1_done flag; (b) drawdown from the FIRST
  candle's high is dominated by the launch spike (pump.fun tokens
  routinely print -90% within minutes regardless of rug status), so the
  fate metric now skips the launch candle and needs >=3 candles.

Method (honest limits, disclosed in the README):
- Slice NEW: new_pools pages 1-5, every Nth pool, up to 40 pools.
- Slice TRENDING: trending_pools (1 call, ~20 pools, mixed ages) — the
  only cheap source of older pools; biased toward active/surviving
  tokens, disclosed.
- Fate (NEW slice): OHLCV minute candles (5m agg) — drawdown from the
  highest high AFTER the launch candle to the last close; "collapsed" =
  down >= 90%. Pools with <3 candles have no fate yet (reported as
  None), never invented.
- Fate (TRENDING slice): h24 price change straight from the pool
  attributes (no extra call); "collapsed" = h24 <= -90%. Different
  metric from NEW — reported separately, never merged.
- Score (static): mint(20) + freeze(15) + honeypot(25) + LP lock(15) +
  top-10 holders(20) + dev holding(15) = max 110, from CURRENT token
  info. These six factors are (near-)static on-chain facts — they do not
  move when the price crashes — so a correlation with later drawdown is
  NOT circular. Bands use the same cutoffs as the full score
  (>=50 High, 25-49 Moderate, <25 Low); disclosed.
- Score (full): the app's complete 9-factor score (adds liquidity, age,
  gt_score) is reported alongside FOR COMPARISON ONLY — it is partly
  circular (a crashed token has low liquidity now, which raises its
  score), and the README says so.
- Output: results JSON + band tables per slice (median fate + %
  collapsed per band, static and full). No cherry-picking: every sampled
  pool reported.

Rate limits: keyless GeckoTerminal ~30 req/min on a shared VM egress IP
that 429s often, so: 2.5s spacing, 5 tries with backoff, resumable
(progress JSON in ~/workspace — survives VM restarts).
"""
import datetime
import json
import os
import sys
import time
import urllib.request
from statistics import median

BASE = "https://api.geckoterminal.com/api/v2"
OUT = os.path.expanduser("~/workspace/solana-longtail/backtest")
os.makedirs(OUT, exist_ok=True)
STATE = os.path.join(OUT, "progress.json")
RESULTS = os.path.join(OUT, "results.json")

PAGES = 5
SAMPLE_N = 40


def get(path, tries=5):
    """Fetch via curl, not urllib: on this VM urllib dies with
    IncompleteRead / RemoteDisconnected through the CONNECT forwarder
    while the same request via curl returns 200. curl is the proven
    route for GeckoTerminal here (verified repeatedly 3 Dec)."""
    import subprocess
    proxy = os.environ.get("https_proxy") or os.environ.get("HTTPS_PROXY") or ""
    last = None
    for i in range(tries):
        try:
            r = subprocess.run(
                ["curl", "-s", "-m", "25", "--proxy", proxy,
                 "-H", "Accept: application/json", BASE + path],
                capture_output=True, text=True, timeout=30)
            if r.returncode != 0:
                raise RuntimeError(f"curl exit {r.returncode}: {r.stderr[:200]}")
            return json.loads(r.stdout)
        except Exception as e:  # noqa: BLE001 - retry on any transient failure
            last = e
            time.sleep(8 * (i + 1))
    raise RuntimeError(f"GET {path} failed after {tries}: {last}")


def num(v):
    try:
        n = float(v)
        return n if n == n and n not in (float("inf"), float("-inf")) else None
    except (TypeError, ValueError):
        return None


def static_score(info, pool):
    """Six (near-)static factors. Returns (score, known_count)."""
    a = pool["attributes"]
    pts = 0
    known = 0
    mint = (info or {}).get("mint_authority")
    if mint == "yes":
        pts += 20
        known += 1
    elif mint == "no":
        known += 1
    freeze = (info or {}).get("freeze_authority")
    if freeze == "yes":
        pts += 15
        known += 1
    elif freeze == "no":
        known += 1
    hp = (info or {}).get("is_honeypot")
    if hp == "yes":
        pts += 25
        known += 1
    elif hp == "no":
        known += 1
    locked = num(a.get("locked_liquidity_percentage"))
    if locked is not None:
        known += 1
        if locked < 50:
            pts += 15
        elif locked < 90:
            pts += 8
    dist = ((info or {}).get("holders") or {}).get("distribution_percentage")
    top10 = num(dist.get("top_10")) if dist else None
    if top10 is not None:
        known += 1
        if top10 >= 60:
            pts += 20
        elif top10 >= 40:
            pts += 15
        elif top10 >= 20:
            pts += 8
    dev = num((info or {}).get("developer_holding_percentage"))
    if dev is not None:
        known += 1
        if dev >= 20:
            pts += 15
        elif dev >= 5:
            pts += 10
        elif dev > 0:
            pts += 5
    return pts, known


def full_score(info, pool):
    """Mirror of src/lib/risk.ts computeRisk (all 9 factors)."""
    a = pool["attributes"]
    pts, known = static_score(info, pool)
    liq = num(a.get("reserve_in_usd"))
    if liq is not None:
        known += 1
        if liq < 1_000:
            pts += 12
        elif liq < 10_000:
            pts += 10
        elif liq < 50_000:
            pts += 5
    try:
        age_h = (time.time() - datetime.datetime.fromisoformat(
            a.get("pool_created_at", "").replace("Z", "+00:00")).timestamp()) / 3600
    except Exception:
        age_h = 0
    known += 1  # age is always known
    if age_h < 1:
        pts += 6
    elif age_h < 24:
        pts += 3
    gt = (info or {}).get("gt_score")
    if gt is not None:
        known += 1
        if gt >= 50:
            pts -= 5
    return max(0, min(100, pts)), known, age_h


def band(score):
    return "High" if score >= 50 else "Moderate" if score >= 25 else "Low"


def age_h(pool):
    try:
        return (time.time() - datetime.datetime.fromisoformat(
            pool["attributes"].get("pool_created_at", "").replace("Z", "+00:00")).timestamp()) / 3600
    except Exception:
        return 0


def collect_new(state):
    pools = state.get("pools", [])
    if not state.get("phase1_done"):
        print("phase 1: fetching new_pools pages 1-5 ...", flush=True)
        for page in range(state.get("last_page", 0) + 1, PAGES + 1):
            d = get(f"/networks/solana/new_pools?page={page}&include=base_token")
            time.sleep(2.5)
            rows = d.get("data", [])
            pools.extend(rows)
            state["pools"] = pools
            state["last_page"] = page
            json.dump(state, open(STATE, "w"))
            print(f"  page {page}: {len(rows)} pools, total {len(pools)}", flush=True)
        if len(pools) > SAMPLE_N:
            step = len(pools) / SAMPLE_N
            pools = [pools[int(i * step)] for i in range(SAMPLE_N)]
        state["pools"] = pools
        state["phase1_done"] = True
        state["results"] = []  # resampling invalidates earlier rows
        json.dump(state, open(STATE, "w"))
        print(f"sampled {len(pools)} new pools", flush=True)
    else:
        print(f"resuming with {len(pools)} sampled new pools", flush=True)
    return pools


def collect_trending(state):
    pools = state.get("trending", [])
    if not state.get("trending_done"):
        print("phase 1b: fetching trending_pools ...", flush=True)
        d = get("/networks/solana/trending_pools?include=base_token")
        time.sleep(2.5)
        pools = d.get("data", [])
        state["trending"] = pools
        state["trending_done"] = True
        json.dump(state, open(STATE, "w"))
        print(f"  trending: {len(pools)} pools", flush=True)
    else:
        print(f"resuming with {len(pools)} trending pools", flush=True)
    return pools


def main():
    state = {}
    if os.path.exists(STATE):
        state = json.load(open(STATE))
    new_pools = collect_new(state)
    trend_pools = collect_trending(state)

    results = state.get("results", [])
    done = {(r["slice"], r["pool"]) for r in results}

    for i, p in enumerate(new_pools):
        addr = p["id"]
        if ("new", addr) in done:
            continue
        base = p["relationships"]["base_token"]["data"]["id"].replace("solana_", "")
        info = None
        try:
            info = get(f"/networks/solana/tokens/{base}/info")["data"]["attributes"]
            time.sleep(2.5)
        except Exception as e:
            print(f"  [new {i}] {addr[:24]}: token info failed: {e}", flush=True)
        rows = []
        try:
            ohlcv = get(f"/networks/solana/pools/{addr.replace('solana_', '')}/ohlcv/minute?aggregate=5&limit=120&currency=usd")
            time.sleep(2.5)
            rows = ohlcv["data"]["attributes"]["ohlcv_list"]
        except Exception as e:
            print(f"  [new {i}] {addr[:24]}: ohlcv failed: {e}", flush=True)
        s_score, s_known = static_score(info, p)
        f_score, f_known, ah = full_score(info, p)
        dd = None
        collapsed = None
        if len(rows) >= 3:
            # Skip the launch candle (candle 0): its high is the launch
            # spike and every pump.fun token draws down ~90% from it.
            hi = max(r[2] for r in rows[1:] if r[2] > 0)
            last_close = rows[-1][4]
            if hi > 0 and last_close > 0:
                dd = (last_close - hi) / hi * 100
                collapsed = dd <= -90
        results.append({
            "slice": "new", "pool": addr, "token": base,
            "symbol": (info or {}).get("symbol"), "age_h": round(ah, 2),
            "static_score": s_score, "static_known": s_known, "static_band": band(s_score),
            "full_score": f_score, "full_known": f_known, "full_band": band(f_score),
            "candles": len(rows),
            "fate_pct": round(dd, 1) if dd is not None else None,
            "collapsed": collapsed,
        })
        print(f"  [new {i}] {addr[:24]} age {ah:.2f}h static {s_score} {band(s_score)} "
              f"full {f_score} {band(f_score)} candles {len(rows)} dd {dd}", flush=True)
        state["results"] = results
        json.dump(state, open(STATE, "w"))

    for i, p in enumerate(trend_pools):
        addr = p["id"]
        if ("trending", addr) in done:
            continue
        base = p["relationships"]["base_token"]["data"]["id"].replace("solana_", "")
        info = None
        try:
            info = get(f"/networks/solana/tokens/{base}/info")["data"]["attributes"]
            time.sleep(2.5)
        except Exception as e:
            print(f"  [trend {i}] {addr[:24]}: token info failed: {e}", flush=True)
        s_score, s_known = static_score(info, p)
        f_score, f_known, ah = full_score(info, p)
        h24 = num(p["attributes"]["price_change_percentage"]["h24"])
        results.append({
            "slice": "trending", "pool": addr, "token": base,
            "symbol": (info or {}).get("symbol"), "age_h": round(ah, 2),
            "static_score": s_score, "static_known": s_known, "static_band": band(s_score),
            "full_score": f_score, "full_known": f_known, "full_band": band(f_score),
            "candles": None,
            "fate_pct": round(h24, 1) if h24 is not None else None,
            "collapsed": (h24 <= -90) if h24 is not None else None,
        })
        print(f"  [trend {i}] {addr[:24]} age {ah:.1f}h static {s_score} {band(s_score)} "
              f"full {f_score} {band(f_score)} h24 {h24}", flush=True)
        state["results"] = results
        json.dump(state, open(STATE, "w"))

    def table(rows, key_band):
        out = {}
        for b in ("Low", "Moderate", "High"):
            rs = [r for r in rows if r[key_band] == b]
            fates = [r["fate_pct"] for r in rs if r["fate_pct"] is not None]
            out[b] = {
                "n": len(rs),
                "n_with_fate": len(fates),
                "median_fate_pct": round(median(fates), 1) if fates else None,
                "collapsed_n": sum(1 for r in rs if r["collapsed"]),
                "collapsed_pct": round(100 * sum(1 for r in rs if r["collapsed"]) / len(fates), 1) if fates else None,
            }
        return out

    new_rows = [r for r in results if r["slice"] == "new"]
    tr_rows = [r for r in results if r["slice"] == "trending"]
    summary = {
        "n": len(results),
        "new_slice_static_bands": table(new_rows, "static_band"),
        "new_slice_full_bands": table(new_rows, "full_band"),
        "trending_slice_static_bands": table(tr_rows, "static_band"),
        "trending_slice_full_bands": table(tr_rows, "full_band"),
        "rows": results,
    }
    json.dump(summary, open(RESULTS, "w"), indent=2)
    print(json.dumps({k: v for k, v in summary.items() if k != "rows"}, indent=2))
    print("wrote", RESULTS)
    return 0


if __name__ == "__main__":
    sys.exit(main())
