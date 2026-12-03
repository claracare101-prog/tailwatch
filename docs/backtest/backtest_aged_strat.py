#!/usr/bin/env python3
"""Tailwatch backtest v4b — AGED STRATIFIED slice (30 tokens at each of
24h / 36h / 48h / 60h / 72h, n=150 total).

Why: the v4 slice (results-aged.json, n=150) turned out to span only
24.0-24.2h — at ~30 new pools/min, 150 consecutive pools cover ~5
minutes of creation time. Calling it "24-72h" would be dishonest. This
run samples 30 consecutive pools at each of five age boundaries, so the
slice genuinely spans 24-72h.

Method: same as v4 (pro-api onchain new_pools with the Analyst key from
CG_API_KEY env only — never logged/written/committed; VERBATIM v2
scoring imported from backtest_trending_ext; fate = h24 % change +
collapsed <= -90%). Extra: records BOTH the free
holders.distribution_percentage.top_10 AND the Analyst top_holders
endpoint top-10 sum, to measure whether Analyst adds anything beyond
the free field (v4 raw check on one token: both 100.0 — agreement, not
a new number; the endpoint's addition is per-holder identity/labels).

Output: results-aged-strat.json + this log.
"""
import json
import os
import sys
import time
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from backtest_aged import find_boundary, get, now, pool_age_h, token_info, top_holders  # noqa: E402
from backtest_trending_ext import band, full_score, spearman, static_score  # noqa: E402

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "results-aged-strat.json")
STRATA = [24, 36, 48, 60, 72]
PER_STRATUM = 30
SLEEP_S = 0.25


def log(*a):
    print(*a, flush=True)


def num(v):
    try:
        n = float(v)
        return n if n == n and n not in (float("inf"), float("-inf")) else None
    except (TypeError, ValueError):
        return None


def collect_stratum(target_h, n_want):
    """30 consecutive pools aged >= target_h, starting at its boundary page."""
    page = find_boundary(target_h)
    log(f"stratum {target_h}h: boundary page {page}")
    start = max(1, page - 1)
    rows = []
    seen = set()
    p = start
    while len(rows) < n_want:
        d = get(f"/networks/solana/new_pools?page={p}&include=base_token")
        time.sleep(SLEEP_S)
        pools = d.get("data", [])
        if not pools:
            log(f"  page {p}: EMPTY — stopping stratum")
            break
        toks = {t["id"].replace("solana_", ""): t for t in d.get("included", [])}
        for pool in pools:
            age = pool_age_h(pool)
            if age is None or age < target_h:
                continue
            base = pool["relationships"]["base_token"]["data"]["id"].replace("solana_", "")
            if base in seen:
                continue
            seen.add(base)
            token = toks.get(base, {})
            info = token_info(base)
            time.sleep(SLEEP_S)
            th_pop, th_top10 = top_holders(base)
            time.sleep(SLEEP_S)
            dist = ((info or {}).get("holders") or {}).get("distribution_percentage") or {}
            dist_top10 = num(dist.get("top_10"))
            ss, sk = static_score(info, pool)
            fs, fk, ah = full_score(info, pool)
            try:
                h24 = float(pool["attributes"]["price_change_percentage"]["h24"])
            except (KeyError, TypeError, ValueError):
                h24 = None
            row = {
                "stratum_h": target_h,
                "address": base,
                "symbol": (token.get("attributes", {}) or {}).get("symbol"),
                "age_h": round(age, 1),
                "static_score": ss, "static_known": sk,
                "full_score": fs, "full_known": fk,
                "static_band": band(ss), "full_band": band(fs),
                "h24_pct": h24,
                "collapsed": bool(h24 is not None and h24 <= -90),
                "mint_active": info.get("mint_authority") == "yes",
                "freeze_active": info.get("freeze_authority") == "yes",
                "honeypot": info.get("is_honeypot") == "yes",
                "dist_top10_pct": dist_top10,
                "top_holders_populated": th_pop,
                "top_holders_top10_pct": th_top10,
            }
            rows.append(row)
            log(f"  [{target_h}h #{len(rows)}] {row['symbol']} age {row['age_h']}h "
                f"static {ss} full {fs} h24 {h24} dist_top10={dist_top10} th_top10={th_top10}")
            if len(rows) >= n_want:
                break
        p += 1
    return rows


def main():
    if not os.environ.get("CG_API_KEY"):
        log("FATAL: CG_API_KEY env var not set.")
        return 2
    all_rows = []
    for t in STRATA:
        all_rows.extend(collect_stratum(t, PER_STRATUM))
    with_fate = [r for r in all_rows if r["h24_pct"] is not None]
    both = [r for r in all_rows
            if r["dist_top10_pct"] is not None and r["top_holders_top10_pct"] is not None]
    agree = [abs(r["dist_top10_pct"] - r["top_holders_top10_pct"]) for r in both]
    by_stratum = {}
    for t in STRATA:
        sub = [r for r in all_rows if r["stratum_h"] == t]
        wf = [r for r in sub if r["h24_pct"] is not None]
        by_stratum[str(t)] = {
            "n": len(sub),
            "median_h24": sorted(r["h24_pct"] for r in wf)[len(wf) // 2] if wf else None,
            "collapsed_n": sum(1 for r in sub if r["collapsed"]),
            "full_bands": {b: sum(1 for r in sub if r["full_band"] == b) for b in ("Low", "Moderate", "High")},
            "spearman_full_h24": round(spearman([r["full_score"] for r in wf],
                                                 [r["h24_pct"] for r in wf]), 3) if len(wf) >= 5 else None,
        }
    summary = {
        "n": len(all_rows),
        "n_with_fate": len(with_fate),
        "by_stratum": by_stratum,
        "static_bands": {b: sum(1 for r in all_rows if r["static_band"] == b) for b in ("Low", "Moderate", "High")},
        "full_bands": {b: sum(1 for r in all_rows if r["full_band"] == b) for b in ("Low", "Moderate", "High")},
        "collapsed_n": sum(1 for r in all_rows if r["collapsed"]),
        "median_h24": sorted(r["h24_pct"] for r in with_fate)[len(with_fate) // 2] if with_fate else None,
        "median_h24_by_full_band": {
            b: (sorted(r["h24_pct"] for r in with_fate if r["full_band"] == b) or [None])[len([r for r in with_fate if r["full_band"] == b]) // 2]
            if any(r["full_band"] == b for r in with_fate) else None for b in ("Low", "Moderate", "High")},
        "collapsed_by_full_band": {
            b: f"{sum(1 for r in all_rows if r['full_band'] == b and r['collapsed'])}/{sum(1 for r in all_rows if r['full_band'] == b)}"
            for b in ("Low", "Moderate", "High")},
        "spearman_static_h24": round(spearman([r["static_score"] for r in with_fate],
                                               [r["h24_pct"] for r in with_fate]), 3) if len(with_fate) >= 5 else None,
        "spearman_full_h24": round(spearman([r["full_score"] for r in with_fate],
                                            [r["h24_pct"] for r in with_fate]), 3) if len(with_fate) >= 5 else None,
        "mint_active_n": sum(1 for r in all_rows if r["mint_active"]),
        "freeze_active_n": sum(1 for r in all_rows if r["freeze_active"]),
        "honeypot_n": sum(1 for r in all_rows if r["honeypot"]),
        "top_holders_populated_n": sum(1 for r in all_rows if r["top_holders_populated"]),
        "dist_vs_endpoint_both_n": len(both),
        "dist_vs_endpoint_median_abs_diff": round(sorted(agree)[len(agree) // 2], 2) if agree else None,
        "dist_vs_endpoint_within_1pt_n": sum(1 for a in agree if a <= 1.0),
    }
    out = {"generated_utc": datetime.now(timezone.utc).isoformat(),
           "slice": "AGED STRATIFIED 24/36/48/60/72h x30 via Analyst key (pro-api onchain new_pools)",
           "summary": summary, "rows": all_rows}
    json.dump(out, open(OUT, "w"), indent=2)
    log(json.dumps(summary, indent=2))
    log(f"wrote {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
