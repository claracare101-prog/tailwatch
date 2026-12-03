#!/usr/bin/env python3
"""Tailwatch backtest v4 — AGED slice (pools 24-72h old, n up to 150).

Why: the aged slice was IMPOSSIBLE on the free plan — new_pools
pagination capped at page 10 (401 "exceeds the allowed max number for
page (10). Upgrade to Analyst plan"). The Analyst API key arrived
3 Dec 21:31 WIB (email 1a23c51019ff9a0a, pro-api.coingecko.com, plan
until 31 Dec 2026) and page 11+ now returns 200. This script uses the
key ONLY from the CG_API_KEY env var — never logged, never written to
disk, never committed, never in front-end code (the email warns a
leaked key takes the entry out of the running; the app stays keyless
GeckoTerminal, the key is used here, offline, for validation only).

Method: binary-search new_pools pages for the 24h boundary (pools are
created ~30/min, so 24h is ~page 2400), then collect consecutive pages
until pools pass 72h old or n reaches 150. Scoring is VERBATIM v2 —
static_score / full_score / band / spearman imported from
backtest_trending_ext.py, not re-implemented. Fate = h24 % change from
pool attributes + collapsed (h24 <= -90%), same as the R4 trending
extension, so the two slices are directly comparable.

Extra (Analyst-only, recorded separately, NOT part of the score):
top_holders endpoint (401 keyless, 200 with the key) is probed per
token to measure how often it populates for aged tokens.

Output: results-aged.json + this log.
"""
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from backtest_trending_ext import (  # noqa: E402 - VERBATIM v2 scoring
    band, full_score, spearman, static_score)

BASE = "https://pro-api.coingecko.com/api/v3/onchain"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "results-aged.json")
CKPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "results-aged-checkpoint.json")
KEY = os.environ.get("CG_API_KEY", "")
TARGET_N = 150
SLEEP_S = 0.25


def load_ckpt():
    try:
        return json.load(open(CKPT))["rows"]
    except Exception:
        return []


def save_ckpt(rows):
    json.dump({"rows": rows}, open(CKPT, "w"))


def log(*a):
    print(*a, flush=True)


def get(path, tries=5):
    proxy = os.environ.get("https_proxy") or os.environ.get("HTTPS_PROXY") or ""
    last = None
    for i in range(tries):
        try:
            r = subprocess.run(
                ["curl", "-s", "-m", "30", "--proxy", proxy,
                 "-H", "Accept: application/json",
                 "-H", "x-cg-pro-api-key: " + KEY, BASE + path],
                capture_output=True, text=True, timeout=40)
            if r.returncode != 0:
                raise RuntimeError(f"curl exit {r.returncode}: {r.stderr[:200]}")
            d = json.loads(r.stdout)
            if "errors" in d:
                raise RuntimeError(f"API errors: {d['errors']}")
            return d
        except Exception as e:  # noqa: BLE001 - retry on any transient failure
            last = e
            time.sleep(5 * (i + 1))
    raise RuntimeError(f"GET {path} failed after {tries}: {last}")


def now():
    return datetime.now(timezone.utc)


def pool_age_h(pool):
    created = pool["attributes"].get("pool_created_at")
    if not created:
        return None
    return (now() - datetime.fromisoformat(created.replace("Z", "+00:00"))).total_seconds() / 3600


def first_age_h(page):
    """Age (hours) of the newest pool on new_pools page `page`; None on error."""
    try:
        d = get(f"/networks/solana/new_pools?page={page}&include=base_token")
        pools = d.get("data", [])
        if not pools:
            return None
        return pool_age_h(pools[0])
    except Exception as e:  # noqa: BLE001 - out-of-range page etc.
        log(f"    probe page {page} failed: {e}")
        return None


def find_boundary(target_h, lo=1, hi=20000):
    """Smallest page whose FIRST pool is older than target_h (binary search).
    Assumes new_pools is sorted newest-first (verified on sampled pages)."""
    # Exponential probe first so hi stays sane if creation slowed.
    p = 1
    while p < hi:
        a = first_age_h(p)
        time.sleep(SLEEP_S)
        if a is None:
            break
        log(f"    probe page {p}: first pool {a:.1f}h old")
        if a > target_h:
            hi = p
            break
        p *= 2
    else:
        return hi
    while lo < hi:
        mid = (lo + hi) // 2
        a = first_age_h(mid)
        time.sleep(SLEEP_S)
        if a is None:
            hi = mid  # treat error as "too deep"
            continue
        log(f"    probe page {mid}: first pool {a:.1f}h old")
        if a > target_h:
            hi = mid
        else:
            lo = mid + 1
    return lo


def token_info(address):
    try:
        d = get(f"/networks/solana/tokens/{address}/info")
        return d.get("data", {}).get("attributes", {})
    except Exception as e:  # noqa: BLE001 - missing token info is a real outcome
        log(f"    token info failed: {e}")
        return {}


def top_holders(address):
    """Analyst-only endpoint. Returns (populated_bool, top10_pct_or_None)."""
    try:
        d = get(f"/networks/solana/tokens/{address}/top_holders")
        holders = ((d.get("data", {}) or {}).get("attributes", {}) or {}).get("holders") or []
        if not holders:
            return False, None
        top10 = sum(float(h.get("percentage", 0) or 0) for h in holders[:10])
        return True, round(top10, 2)
    except Exception as e:  # noqa: BLE001
        log(f"    top_holders failed: {e}")
        return False, None


def main():
    if not KEY:
        log("FATAL: CG_API_KEY env var not set — key must come from env, never from disk.")
        return 2
    log("key present (length %d, NOT printed)" % len(KEY))
    log("finding 24h boundary page ...")
    p24 = find_boundary(24)
    log(f"24h boundary: page {p24}")
    start_page = max(1, p24 - 1)
    log(f"collecting from page {start_page} until 72h old or n={TARGET_N} ...")
    rows = load_ckpt()
    seen = {r["address"] for r in rows}
    if rows:
        log(f"resumed from checkpoint: {len(rows)} rows already collected")
    page = start_page
    stop = False
    while len(rows) < TARGET_N and not stop:
        d = get(f"/networks/solana/new_pools?page={page}&include=base_token")
        time.sleep(SLEEP_S)
        pools = d.get("data", [])
        if not pools:
            log(f"page {page}: EMPTY — stopping")
            break
        toks = {t["id"].replace("solana_", ""): t for t in d.get("included", [])}
        ages = [pool_age_h(p) for p in pools]
        log(f"page {page}: {len(pools)} pools, ages {min(a for a in ages if a is not None):.1f}-"
            f"{max(a for a in ages if a is not None):.1f}h")
        for pool in pools:
            age = pool_age_h(pool)
            if age is None:
                continue
            if age > 72:
                stop = True
                break
            if age < 24:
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
            ss, sk = static_score(info, pool)
            fs, fk, ah = full_score(info, pool)
            try:
                h24 = float(pool["attributes"]["price_change_percentage"]["h24"])
            except (KeyError, TypeError, ValueError):
                h24 = None
            row = {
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
                "top_holders_populated": th_pop,
                "top_holders_top10_pct": th_top10,
            }
            rows.append(row)
            save_ckpt(rows)
            log(f"  [{len(rows)}] {row['symbol']} age {row['age_h']}h static {ss} "
                f"{row['static_band']} full {fs} h24 {h24} th_pop={th_pop}")
            if len(rows) >= TARGET_N:
                break
        page += 1
    with_fate = [r for r in rows if r["h24_pct"] is not None]
    ages = sorted(r["age_h"] for r in rows)
    summary = {
        "n": len(rows),
        "n_with_fate": len(with_fate),
        "age_h_min": ages[0] if ages else None,
        "age_h_max": ages[-1] if ages else None,
        "age_h_median": ages[len(ages) // 2] if ages else None,
        "start_page": start_page,
        "end_page": page - 1,
        "static_bands": {b: sum(1 for r in rows if r["static_band"] == b) for b in ("Low", "Moderate", "High")},
        "full_bands": {b: sum(1 for r in rows if r["full_band"] == b) for b in ("Low", "Moderate", "High")},
        "collapsed_n": sum(1 for r in rows if r["collapsed"]),
        "median_h24": sorted(r["h24_pct"] for r in with_fate)[len(with_fate) // 2] if with_fate else None,
        "median_h24_by_full_band": {
            b: (sorted(r["h24_pct"] for r in with_fate if r["full_band"] == b) or [None])[len([r for r in with_fate if r["full_band"] == b]) // 2]
            if any(r["full_band"] == b for r in with_fate) else None for b in ("Low", "Moderate", "High")},
        "spearman_static_h24": round(spearman([r["static_score"] for r in with_fate],
                                               [r["h24_pct"] for r in with_fate]), 3) if len(with_fate) >= 5 else None,
        "spearman_full_h24": round(spearman([r["full_score"] for r in with_fate],
                                            [r["h24_pct"] for r in with_fate]), 3) if len(with_fate) >= 5 else None,
        "mint_active_n": sum(1 for r in rows if r["mint_active"]),
        "freeze_active_n": sum(1 for r in rows if r["freeze_active"]),
        "honeypot_n": sum(1 for r in rows if r["honeypot"]),
        "top_holders_populated_n": sum(1 for r in rows if r["top_holders_populated"]),
    }
    out = {"generated_utc": now().isoformat(),
           "slice": "AGED 24-72h via Analyst key (pro-api onchain new_pools)",
           "summary": summary, "rows": rows}
    json.dump(out, open(OUT, "w"), indent=2)
    log(json.dumps(summary, indent=2))
    log(f"wrote {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
