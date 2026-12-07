// Tailwatch risk score — transparent, 0–100, higher = riskier.
//
// Every factor shows its raw value and its point contribution in the UI, so
// the score is never a black box. Unknowns are displayed as "unknown" and
// contribute 0 points — they are NEVER silently counted as bad (a fresh token
// simply has no holder data yet; that is a fact, not a sin). The score is a
// screening aid, not investment advice, and the UI says so.
//
// Weights (total possible 100):
//   mint authority still active ......... +20
//   freeze authority still active ....... +15
//   honeypot flag ........................ +25
//   LP locked < 50% / 50–90% ............. +15 / +8
//   top-10 holders > 60% / 40–60% / 20–40 +20 / +15 / +8
//   dev holding > 20% / 5–20% / < 5% ..... +15 / +10 / +5
//   liquidity < $1k / $1–10k / $10–50k ... +12 / +10 / +5
//   age < 1h / 1–24h ..................... +6 / +3
//   gt_score >= 50 (CoinGecko trust) ..... −5 (floor 0)
//
// Bands: 0–24 Low · 25–49 Moderate · 50–74 High · 75–100 Extreme.

import type { Pool, TokenInfoAttrs } from './gecko'

export type FactorStatus = 'good' | 'warn' | 'bad' | 'unknown'

export interface RiskFactor {
  id: string
  label: string
  value: string
  detail: string
  points: number
  maxPoints: number
  status: FactorStatus
}

export interface RiskScore {
  score: number
  band: 'Low' | 'Moderate' | 'High' | 'Extreme'
  factors: RiskFactor[]
  unknowns: number
  // How many of the 9 factors had real data behind them. A score built on
  // 4 known factors is weaker evidence than the same score on 9 — the UI
  // says so instead of letting a low number look reassuring on its own.
  knownFactors: number
  // True when BOTH LP lock and holder distribution are unknown: the token
  // is too new for the two fields that would catch most rugs. The UI then
  // shows "Inconclusive — too new to call" instead of a reassuring Low band.
  inconclusive: boolean
}

const num = (v: string | null | undefined): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// ---------------------------------------------------------------------------
// Quick risk (feed only): from pool attributes alone — LP lock, liquidity,
// age. Max 33 points. It is labelled "Quick" everywhere it appears, and the
// detail panel replaces it with the full 9-factor score once token info
// loads. Never presented as the full score.
// ---------------------------------------------------------------------------
export function quickRisk(pool: Pool): { score: number; band: 'Low' | 'Moderate' | 'High' | 'Extreme' } {
  let s = 0
  const a = pool.attributes
  const locked = a.locked_liquidity_percentage === null ? null : Number(a.locked_liquidity_percentage)
  if (locked !== null && locked < 50) s += 15
  else if (locked !== null && locked < 90) s += 8
  const liq = a.reserve_in_usd === null ? null : Number(a.reserve_in_usd)
  if (liq !== null && liq < 1_000) s += 12
  else if (liq !== null && liq < 10_000) s += 10
  else if (liq !== null && liq < 50_000) s += 5
  const ageMin = (Date.now() - new Date(a.pool_created_at).getTime()) / 60_000
  if (ageMin < 60) s += 6
  else if (ageMin < 24 * 60) s += 3
  const band = s >= 25 ? 'Extreme' : s >= 17 ? 'High' : s >= 9 ? 'Moderate' : 'Low'
  return { score: s, band }
}

export function computeRisk(pool: Pool, info: TokenInfoAttrs | null): RiskScore {
  const factors: RiskFactor[] = []
  const a = pool.attributes

  // 1 — Mint authority
  const mint = info?.mint_authority ?? null
  factors.push(
    mint === 'yes'
      ? { id: 'mint', label: 'Mint authority', value: 'Still active', detail: 'Dev can mint new supply at will.', points: 20, maxPoints: 20, status: 'bad' }
      : mint === 'no'
        ? { id: 'mint', label: 'Mint authority', value: 'Revoked', detail: 'Supply is fixed — no new tokens can be minted.', points: 0, maxPoints: 20, status: 'good' }
        : { id: 'mint', label: 'Mint authority', value: 'Unknown', detail: 'CoinGecko has no mint-authority data for this token yet.', points: 0, maxPoints: 20, status: 'unknown' },
  )

  // 2 — Freeze authority
  const freeze = info?.freeze_authority ?? null
  factors.push(
    freeze === 'yes'
      ? { id: 'freeze', label: 'Freeze authority', value: 'Still active', detail: 'Dev can freeze any holder\u2019s tokens.', points: 15, maxPoints: 15, status: 'bad' }
      : freeze === 'no'
        ? { id: 'freeze', label: 'Freeze authority', value: 'Revoked', detail: 'No one can freeze holder balances.', points: 0, maxPoints: 15, status: 'good' }
        : { id: 'freeze', label: 'Freeze authority', value: 'Unknown', detail: 'CoinGecko has no freeze-authority data for this token yet.', points: 0, maxPoints: 15, status: 'unknown' },
  )

  // 3 — Honeypot flag
  const hp = info?.is_honeypot ?? null
  factors.push(
    hp === 'yes'
      ? { id: 'honeypot', label: 'Honeypot check', value: 'Flagged honeypot', detail: 'CoinGecko flags this token as a honeypot — sells may fail.', points: 25, maxPoints: 25, status: 'bad' }
      : hp === 'no'
        ? { id: 'honeypot', label: 'Honeypot check', value: 'Not flagged', detail: 'No honeypot flag from CoinGecko.', points: 0, maxPoints: 25, status: 'good' }
        : { id: 'honeypot', label: 'Honeypot check', value: 'Unknown', detail: 'CoinGecko has not classified this token yet.', points: 0, maxPoints: 25, status: 'unknown' },
  )

  // 4 — LP locked %
  const locked = num(a.locked_liquidity_percentage)
  factors.push(
    locked === null
      ? { id: 'lp', label: 'LP locked', value: 'Unknown', detail: 'No lock recorded for this pool/DEX (common on Meteora and seconds-old pools).', points: 0, maxPoints: 15, status: 'unknown' }
      : locked >= 90
        ? { id: 'lp', label: 'LP locked', value: `${locked.toFixed(2)}%`, detail: 'Nearly all liquidity is locked — dev cannot pull it.', points: 0, maxPoints: 15, status: 'good' }
        : locked >= 50
          ? { id: 'lp', label: 'LP locked', value: `${locked.toFixed(2)}%`, detail: 'Part of the liquidity is unlocked and could be removed.', points: 8, maxPoints: 15, status: 'warn' }
          : { id: 'lp', label: 'LP locked', value: `${locked.toFixed(2)}%`, detail: 'Most liquidity is unlocked — rug-pull risk is high.', points: 15, maxPoints: 15, status: 'bad' },
  )

  // 5 — Top-10 holder concentration (established tokens only; null on fresh ones)
  const top10 = info?.holders?.distribution_percentage
    ? num(info.holders.distribution_percentage.top_10)
    : null
  factors.push(
    top10 === null
      ? { id: 'holders', label: 'Top-10 holders', value: 'Too new — no data', detail: 'Holder distribution is not published yet for this token. Dev holding % (below) still applies.', points: 0, maxPoints: 20, status: 'unknown' }
      : top10 < 20
        ? { id: 'holders', label: 'Top-10 holders', value: `${top10.toFixed(1)}% of supply`, detail: 'Supply is spread out — no small group can dump the price alone.', points: 0, maxPoints: 20, status: 'good' }
        : top10 < 40
          ? { id: 'holders', label: 'Top-10 holders', value: `${top10.toFixed(1)}% of supply`, detail: 'Moderate concentration — watch the largest wallets.', points: 8, maxPoints: 20, status: 'warn' }
          : top10 < 60
            ? { id: 'holders', label: 'Top-10 holders', value: `${top10.toFixed(1)}% of supply`, detail: 'High concentration — ten wallets control a large share.', points: 15, maxPoints: 20, status: 'bad' }
            : { id: 'holders', label: 'Top-10 holders', value: `${top10.toFixed(1)}% of supply`, detail: 'Extreme concentration — ten wallets can move the price at will.', points: 20, maxPoints: 20, status: 'bad' },
  )

  // 6 — Dev holding %
  const dev = info ? num(info.developer_holding_percentage) : null
  factors.push(
    dev === null
      ? { id: 'dev', label: 'Dev holding', value: 'Unknown', detail: 'No developer wallet data for this token.', points: 0, maxPoints: 15, status: 'unknown' }
      : dev === 0
        ? { id: 'dev', label: 'Dev holding', value: '0%', detail: 'The deployer holds none of the supply.', points: 0, maxPoints: 15, status: 'good' }
        : dev < 5
          ? { id: 'dev', label: 'Dev holding', value: `${dev.toFixed(2)}%`, detail: 'Small dev bag — limited dump risk from the deployer.', points: 5, maxPoints: 15, status: 'warn' }
          : dev < 20
            ? { id: 'dev', label: 'Dev holding', value: `${dev.toFixed(2)}%`, detail: 'Meaningful dev bag — a dev sell would move the price.', points: 10, maxPoints: 15, status: 'bad' }
            : { id: 'dev', label: 'Dev holding', value: `${dev.toFixed(2)}%`, detail: 'Large dev bag — the deployer can dump on holders.', points: 15, maxPoints: 15, status: 'bad' },
  )

  // 7 — Liquidity depth
  const liq = num(a.reserve_in_usd)
  factors.push(
    liq === null
      ? { id: 'liq', label: 'Liquidity', value: 'Unknown', detail: 'No liquidity figure reported for this pool.', points: 0, maxPoints: 12, status: 'unknown' }
      : liq >= 50_000
        ? { id: 'liq', label: 'Liquidity', value: `$${Math.round(liq).toLocaleString()}`, detail: 'Deep liquidity — buys and sells move the price less.', points: 0, maxPoints: 12, status: 'good' }
        : liq >= 10_000
          ? { id: 'liq', label: 'Liquidity', value: `$${Math.round(liq).toLocaleString()}`, detail: 'Thin-ish liquidity — moderate slippage on larger trades.', points: 5, maxPoints: 12, status: 'warn' }
          : liq >= 1_000
            ? { id: 'liq', label: 'Liquidity', value: `$${Math.round(liq).toLocaleString()}`, detail: 'Thin liquidity — even small trades swing the price.', points: 10, maxPoints: 12, status: 'bad' }
            : { id: 'liq', label: 'Liquidity', value: `$${Math.round(liq).toLocaleString()}`, detail: 'Almost no liquidity — price is trivially manipulable.', points: 12, maxPoints: 12, status: 'bad' },
  )

  // 8 — Age (very new = unproven, not automatically a scam)
  const ageMin = (Date.now() - new Date(a.pool_created_at).getTime()) / 60_000
  factors.push(
    ageMin >= 24 * 60
      ? { id: 'age', label: 'Pool age', value: `${Math.floor(ageMin / 60)}h old`, detail: 'Pool has survived more than a day.', points: 0, maxPoints: 6, status: 'good' }
      : ageMin >= 60
        ? { id: 'age', label: 'Pool age', value: `${Math.floor(ageMin / 60)}h ${Math.floor(ageMin % 60)}m old`, detail: 'Hours old — early, but some trading history exists.', points: 3, maxPoints: 6, status: 'warn' }
        : { id: 'age', label: 'Pool age', value: `${Math.max(1, Math.floor(ageMin))}m old`, detail: 'Minutes old — brand new and unproven.', points: 6, maxPoints: 6, status: 'warn' },
  )

  // 9 — CoinGecko trust score (a bonus, never a penalty)
  const gt = info?.gt_score ?? null
  if (gt !== null && gt >= 50) {
    factors.push({
      id: 'gt', label: 'CoinGecko trust (gt_score)', value: `${gt.toFixed(1)} / 100`,
      detail: 'CoinGecko rates this token\u2019s pool, trading and info quality highly — small bonus.',
      points: -5, maxPoints: 0, status: 'good',
    })
  } else if (gt !== null) {
    factors.push({
      id: 'gt', label: 'CoinGecko trust (gt_score)', value: `${gt.toFixed(1)} / 100`,
      detail: 'CoinGecko trust score is low — no bonus, no penalty.',
      points: 0, maxPoints: 0, status: 'warn',
    })
  } else {
    factors.push({
      id: 'gt', label: 'CoinGecko trust (gt_score)', value: 'Unknown',
      detail: 'CoinGecko has not scored this token yet.',
      points: 0, maxPoints: 0, status: 'unknown',
    })
  }

  const raw = factors.reduce((s, f) => s + f.points, 0)
  const score = Math.max(0, Math.min(100, raw))
  const band: RiskScore['band'] =
    score >= 75 ? 'Extreme' : score >= 50 ? 'High' : score >= 25 ? 'Moderate' : 'Low'
  const unknowns = factors.filter((f) => f.status === 'unknown').length
  const lpUnknown = factors.find((f) => f.id === 'lp')?.status === 'unknown'
  const holdersUnknown = factors.find((f) => f.id === 'holders')?.status === 'unknown'
  return {
    score,
    band,
    factors,
    unknowns,
    knownFactors: factors.length - unknowns,
    // LP lock + holder concentration are the two fields that catch most
    // rugs; when both are missing the token is too new to call either way.
    inconclusive: lpUnknown && holdersUnknown,
  }
}
