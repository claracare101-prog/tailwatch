#!/usr/bin/env python3
"""Tailwatch backtest v3b — TRENDING extension (pages 1-10, n up to 200).

Why: the aged slice (24-72h via new_pools) is IMPOSSIBLE on the free
plan — new_pools pagination caps at page 10 (401 "exceeds the allowed max
number for page (10). Upgrade to Analyst plan"). The Analyst plan (and
its top_holders endpoint) needs phone registration. So the only aged
pools reachable free are the trending ones — and v2 sampled only page 1
(n=20, all Low, Spearman(static, h24)=0.19, noise). Pages 1-10 give up
to 200 pools, all with h24 fates in their attributes (no OHLCV needed),
which is the largest validation sample the free plan allows.

Method: same static/full scoring as backtest.py v2. Fate = h24 % change
from pool attributes. Collapsed = h24 <= -90%. Report band tables +
Spearman(static, h24) + Spearman(full, h24) + prevalence of active
mint/freeze/honeypot across the sample.

Output: results-trending-ext.json + this log.
"""
import json
import math
import os
import subprocess
import sys
import time
from datetime import datetime, timezone

BASE = "https://api.geckoterminal.com/api/v2"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "results-trending-ext.json")
SLEEP_S = 2.5


def log(*a):
    print(*a, flush=True)


def get(path, tries=5):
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


def now():
    return datetime.now(timezone.utc)


def pool_age_h(pool):
    created = pool["attributes"].get("pool_created_at")
    if not created:
        return None
    return (now() - datetime.fromisoformat(created.replace("Z", "+00:00"))).total_seconds() / 3600


def num(v):
    try:
        n = float(v)
        return n if n == n and n not in (float("inf"), float("-inf")) else None
    except (TypeError, ValueError):
        return None


def static_score(info, pool):
    """Six (near-)static factors. Returns (score, known_count).
    VERBATIM copy of backtest.py v2 — do not 'simplify': the graduated
    tiers (LP 15/8, top10 20/15/8, dev 15/10/5) are the app's real
    weights, and the field names are the token-info endpoint's
    (mint_authority 'yes'/'no', is_honeypot, locked_liquidity_percentage,
    holders.distribution_percentage.top_10, developer_holding_percentage)."""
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
    """Mirror of src/lib/risk.ts computeRisk (all 9 factors). VERBATIM v2."""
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
        age_h = (time.time() - datetime.fromisoformat(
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
    return "High" if score >= 50 else ("Moderate" if score >= 25 else "Low")


def token_info(address):
    """Same call as backtest.py v2: /tokens/{address}/info, attributes dict."""
    try:
        d = get(f"/networks/solana/tokens/{address}/info")
        return d.get("data", {}).get("attributes", {})
    except Exception as e:  # noqa: BLE001 - missing token info is a real outcome
        log(f"    token info failed: {e}")
        return {}


def spearman(xs, ys):
    def rank(v):
        order = sorted(range(len(v)), key=lambda i: v[i])
        r = [0] * len(v)
        for pos, i in enumerate(order):
            r[i] = pos + 1
        return r
    rx, ry = rank(xs), rank(ys)
    n = len(xs)
    mx, my = sum(rx) / n, sum(ry) / n
    num = sum((a - mx) * (b - my) for a, b in zip(rx, ry))
    den = math.sqrt(sum((a - mx) ** 2 for a in rx) * sum((b - my) ** 2 for b in ry))
    return num / den if den else float("nan")


def main():
    rows = []
    seen = set()
    for page in range(1, 11):
        d = get(f"/networks/solana/trending_pools?page={page}&include=base_token")
        time.sleep(SLEEP_S)
        pools = d.get("data", [])
        if not pools:
            log(f"trending page {page}: EMPTY/errors {d.get('errors')} — stopping")
            break
        toks = {t["id"].replace("solana_", ""): t for t in d.get("included", [])}
        log(f"trending page {page}: {len(pools)} pools")
        for pool in pools:
            base = pool["relationships"]["base_token"]["data"]["id"].replace("solana_", "")
            if base in seen:
                continue
            seen.add(base)
            token = toks.get(base, {})
            info = token_info(base)
            time.sleep(SLEEP_S)
            ss, sk = static_score(info, pool)
            fs, fk, ah = full_score(info, pool)
            try:
                h24 = float(pool["attributes"]["price_change_percentage"]["h24"])
            except (KeyError, TypeError, ValueError):
                h24 = None
            age = pool_age_h(pool)
            row = {
                "address": base,
                "symbol": (token.get("attributes", {}) or {}).get("symbol"),
                "age_h": round(age, 1) if age is not None else None,
                "static_score": ss, "static_known": sk,
                "full_score": fs, "full_known": fk,
                "static_band": band(ss), "full_band": band(fs),
                "h24_pct": h24,
                "collapsed": bool(h24 is not None and h24 <= -90),
                "mint_active": info.get("mint_authority") == "yes",
                "freeze_active": info.get("freeze_authority") == "yes",
                "honeypot": info.get("is_honeypot") == "yes",
            }
            rows.append(row)
            log(f"  [{len(rows)}] {row['symbol']} age {row['age_h']}h static {ss} {row['static_band']} "
                f"full {fs} h24 {h24}")
    with_fate = [r for r in rows if r["h24_pct"] is not None]
    summary = {
        "n": len(rows),
        "n_with_fate": len(with_fate),
        "static_bands": {b: sum(1 for r in rows if r["static_band"] == b) for b in ("Low", "Moderate", "High")},
        "full_bands": {b: sum(1 for r in rows if r["full_band"] == b) for b in ("Low", "Moderate", "High")},
        "collapsed_n": sum(1 for r in rows if r["collapsed"]),
        "median_h24": sorted(r["h24_pct"] for r in with_fate)[len(with_fate) // 2] if with_fate else None,
        "spearman_static_h24": round(spearman([r["static_score"] for r in with_fate],
                                               [r["h24_pct"] for r in with_fate]), 3) if len(with_fate) >= 5 else None,
        "spearman_full_h24": round(spearman([r["full_score"] for r in with_fate],
                                            [r["h24_pct"] for r in with_fate]), 3) if len(with_fate) >= 5 else None,
        "mint_active_n": sum(1 for r in rows if r["mint_active"]),
        "freeze_active_n": sum(1 for r in rows if r["freeze_active"]),
        "honeypot_n": sum(1 for r in rows if r["honeypot"]),
    }
    out = {"generated_utc": now().isoformat(), "summary": summary, "rows": rows}
    json.dump(out, open(OUT, "w"), indent=2)
    log(json.dumps(summary, indent=2))
    log(f"wrote {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
