// Tailwatch AI Analyst — client side.
//
// The LLM never runs in the browser and no LLM key exists here. The browser
// sends a compact snapshot of the LIVE data it already holds to the
// Tailwatch proxy Worker (POST /analyst, VITE_ANALYST_PROXY); the Worker
// calls the LLM server-side and returns a brief + anomaly flags. Every flag
// must cite evidence drawn from the snapshot — the Worker drops flags whose
// evidence does not match, and this module re-checks every flag a second
// time against the exact snapshot that was sent, before anything renders.
// A flag whose evidence no longer matches is labelled "could not verify",
// never shown as verified.

import { baseTokenAddress, dexName, type IncludedToken, type Pool } from './gecko'
import { quickRisk } from './risk'

const PROXY = (import.meta.env.VITE_ANALYST_PROXY as string | undefined ?? '').replace(/\/$/, '')

export function analystEnabled(): boolean {
  return PROXY.length > 0
}

export interface TokenSnapshot {
  address: string
  symbol: string
  name: string
  dex: string
  ageMin: number
  priceUsd: number | null
  liqUsd: number | null
  volH24: number | null
  ch5: number | null
  ch1: number | null
  ch24: number | null
  buysH24: number | null
  sellsH24: number | null
  quickScore: number
  quickBand: string
  lpLockedPct: number | null
  score?: number
  band?: string
  knownFactors?: number
  inconclusive?: boolean
  mint?: string
  freeze?: string
  honeypot?: string
  top10Pct?: number | null
  devPct?: number | null
  gtScore?: number | null
}

export interface AnalystFlag {
  tokenAddress: string
  symbol: string
  severity: 'high' | 'medium' | 'low'
  title: string
  claim: string
  evidence: Record<string, number | string>
}

export interface AnalystResult {
  brief: string
  flags: AnalystFlag[]
  caveats: string
  model: string
  generatedAt: number
  tokensAnalyzed: number
}

const num = (v: string | null | undefined): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

export function poolSnapshot(pool: Pool, token: IncludedToken | null): TokenSnapshot {
  const a = pool.attributes
  const q = quickRisk(pool)
  return {
    address: baseTokenAddress(pool),
    symbol: token?.attributes.symbol ?? '',
    name: token?.attributes.name ?? a.name.split(' / ')[0],
    dex: dexName(pool),
    ageMin: Math.round(((Date.now() - new Date(a.pool_created_at).getTime()) / 60_000) * 10) / 10,
    priceUsd: num(a.base_token_price_usd),
    liqUsd: num(a.reserve_in_usd),
    volH24: num(a.volume_usd.h24),
    ch5: num(a.price_change_percentage.m5),
    ch1: num(a.price_change_percentage.h1),
    ch24: num(a.price_change_percentage.h24),
    buysH24: a.transactions?.h24?.buys ?? null,
    sellsH24: a.transactions?.h24?.sells ?? null,
    quickScore: q.score,
    quickBand: q.band,
    lpLockedPct: num(a.locked_liquidity_percentage),
  }
}

// The cohort the Analyst reads: the newest pools in the live feed, one
// snapshot per token (a token can appear in two pools — keep the newest).
export function cohortSnapshots(
  pools: Pool[],
  tokens: Map<string, IncludedToken>,
  limit = 30,
): TokenSnapshot[] {
  const seen = new Set<string>()
  const out: TokenSnapshot[] = []
  const sorted = [...pools].sort(
    (x, y) => new Date(y.attributes.pool_created_at).getTime() - new Date(x.attributes.pool_created_at).getTime(),
  )
  for (const p of sorted) {
    const addr = baseTokenAddress(p)
    if (seen.has(addr)) continue
    seen.add(addr)
    out.push(poolSnapshot(p, tokens.get(addr) ?? null))
    if (out.length >= limit) break
  }
  return out
}

export async function requestAnalystBrief(snapshots: TokenSnapshot[]): Promise<AnalystResult> {
  if (!analystEnabled()) throw new Error('AI Analyst is not configured in this build.')
  const ctrl = new AbortController()
  // The Worker walks a provider chain with a 60s deadline when the
  // primary model is down, so the client must outwait that walk.
  const timer = setTimeout(() => ctrl.abort(), 75_000)
  try {
    const res = await fetch(`${PROXY}/analyst`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ tokens: snapshots }),
      signal: ctrl.signal,
    })
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!res.ok) {
      throw new Error(
        typeof data?.error === 'string' ? data.error : `AI Analyst failed (HTTP ${res.status}).`,
      )
    }
    if (!data || typeof data.brief !== 'string' || !Array.isArray(data.flags)) {
      throw new Error('AI Analyst returned an unexpected response.')
    }
    return data as unknown as AnalystResult
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new Error('AI Analyst timed out — the LLM took too long. Try again.')
    }
    throw e instanceof Error ? e : new Error('AI Analyst failed.')
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------------------
// Second verification pass (client side). Each flag's evidence is compared
// against the exact snapshot the LLM was given. Numbers must match within
// 5% (prices move between snapshots and render); strings must match
// exactly. Returns, per flag, whether ALL its evidence matched.
// ---------------------------------------------------------------------------
export function verifyFlag(flag: AnalystFlag, snapshot: TokenSnapshot): boolean {
  const entries = Object.entries(flag.evidence)
  if (entries.length === 0) return false
  for (const [k, v] of entries) {
    const actual = (snapshot as unknown as Record<string, unknown>)[k]
    if (actual === null || actual === undefined) return false
    if (typeof v === 'number' && typeof actual === 'number') {
      if (!Number.isFinite(actual)) return false
      // Purely RELATIVE tolerance (5%) with a negligible epsilon floor —
      // same fix as the Worker (7 Dec): an absolute $0.01 floor would
      // accept a claimed $0.009 as "matching" an actual $0.00000001.
      const tol = Math.max(Math.abs(actual) * 0.05, 1e-12)
      if (Math.abs(v - actual) > tol) return false
    } else if (v !== actual) {
      return false
    }
  }
  return true
}

export const EVIDENCE_LABELS: Record<string, string> = {
  ageMin: 'Age (min)',
  priceUsd: 'Price (USD)',
  liqUsd: 'Liquidity (USD)',
  volH24: 'Volume 24h (USD)',
  ch5: 'Change 5m (%)',
  ch1: 'Change 1h (%)',
  ch24: 'Change 24h (%)',
  buysH24: 'Buys 24h',
  sellsH24: 'Sells 24h',
  quickScore: 'Quick risk score',
  lpLockedPct: 'LP locked (%)',
  score: 'Risk score (9-factor)',
  top10Pct: 'Top-10 holders (%)',
  devPct: 'Dev holding (%)',
  gtScore: 'CoinGecko trust',
  mint: 'Mint authority',
  freeze: 'Freeze authority',
  honeypot: 'Honeypot flag',
}

export function formatEvidenceValue(k: string, v: number | string): string {
  if (typeof v === 'string') return v
  if (k === 'priceUsd') return v === 0 ? '0' : v.toExponential(2)
  if (Math.abs(v) >= 1000) return v.toLocaleString(undefined, { maximumFractionDigits: 1 })
  if (Math.abs(v) < 0.01 && v !== 0) return v.toExponential(2)
  return String(Math.round(v * 100) / 100)
}
