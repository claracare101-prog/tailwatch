// Live holder-concentration overlay for the risk score.
//
// The frozen 9-factor model in risk.ts reads top-10 concentration from
// CoinGecko's published distribution, which is null on fresh tokens — the
// factor then shows "unknown" and contributes 0. The Analyst top-holders
// endpoint (via the proxy Worker) often has live data for exactly those
// tokens. This overlay applies the SAME thresholds as the frozen factor to
// the live top-10 percentage and reports the score the token would carry
// with that evidence included. risk.ts itself is untouched: it is the
// frozen model under prospective-cohort validation, and its verbatim
// check requires the file byte-identical to the frozen commit.

import type { RiskScore } from './risk'

export interface HolderOverlay {
  top10Pct: number
  points: number
  baseScore: number
  adjustedScore: number
  adjustedBand: RiskScore['band']
  // True when the frozen factor had no distribution data, so the overlay
  // adds genuinely new evidence instead of restating the same number.
  fillsUnknown: boolean
  label: string
}

export function holderPoints(top10Pct: number): number {
  if (top10Pct < 20) return 0
  if (top10Pct < 40) return 8
  if (top10Pct < 60) return 15
  return 20
}

export function holderOverlay(risk: RiskScore, top10Pct: number | null): HolderOverlay | null {
  if (top10Pct === null || !Number.isFinite(top10Pct) || top10Pct < 0) return null
  const factor = risk.factors.find((f) => f.id === 'holders')
  const fillsUnknown = factor?.status === 'unknown'
  const points = holderPoints(top10Pct)
  // Replace the frozen factor's contribution (0 when unknown) with the
  // live-evidence points; every other factor stays exactly as scored.
  const adjustedScore = Math.max(
    0,
    Math.min(100, risk.score - (factor?.points ?? 0) + points),
  )
  const adjustedBand: RiskScore['band'] =
    adjustedScore >= 75 ? 'Extreme' : adjustedScore >= 50 ? 'High' : adjustedScore >= 25 ? 'Moderate' : 'Low'
  const label =
    points === 0
      ? 'spread out'
      : points === 8
        ? 'moderate concentration'
        : points === 15
          ? 'high concentration'
          : 'extreme concentration'
  return {
    top10Pct,
    points,
    baseScore: risk.score,
    adjustedScore,
    adjustedBand,
    fillsUnknown,
    label,
  }
}
