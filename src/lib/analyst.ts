// Analyst-plan data via the Tailwatch proxy Worker — live top-holders in
// the app, key server-side. The CoinGecko Analyst key NEVER reaches the
// browser: the app only talks to the Worker URL set at build time via
// VITE_ANALYST_PROXY. If the proxy is unset (or any call fails), every
// function here returns null and the UI falls back to the keyless
// token-info distribution it already shows — the app never breaks.

import type { IncludedToken, Pool } from './gecko'

const PROXY = (import.meta.env.VITE_ANALYST_PROXY as string | undefined ?? '').replace(/\/$/, '')

export function analystEnabled(): boolean {
  return PROXY.length > 0
}

export interface TopHolder {
  rank: number
  address: string
  label: string | null
  percentage: number
}

export interface TopHoldersResult {
  holders: TopHolder[]
  top10Pct: number
}

// 5-min in-memory cache per address — the detail panel and the risk score
// both read it, and reopening a token never refetches within the window.
const cache = new Map<string, { at: number; data: TopHoldersResult }>()

export async function fetchTopHolders(address: string): Promise<TopHoldersResult | null> {
  if (!analystEnabled()) return null
  const hit = cache.get(address)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.data
  try {
    const res = await fetch(`${PROXY}/top-holders?address=${encodeURIComponent(address)}&holders=10`, {
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) return null
    const d = (await res.json()) as { data?: { attributes?: { holders?: Array<{ rank?: number; address?: string; label?: string | null; percentage?: string | number | null }> } } }
    const holders = (d.data?.attributes?.holders ?? [])
      .map((h, i) => ({
        rank: h.rank ?? i + 1,
        address: h.address ?? '',
        label: h.label ?? null,
        percentage: Number(h.percentage ?? 0) || 0,
      }))
      .filter((h) => h.address.length > 0)
    if (holders.length === 0) return null
    const data: TopHoldersResult = {
      holders,
      top10Pct: holders.slice(0, 10).reduce((s, h) => s + h.percentage, 0),
    }
    cache.set(address, { at: Date.now(), data })
    return data
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Aged slice — pools 24-72h old, reached through the Worker's /new-pools
// route. The keyless GeckoTerminal plan stops at page 10, which is only
// minutes of Solana launches; the Analyst plan pages thousands deep, so a
// pool created yesterday sits around page ~3,000. The launch rate drifts,
// so we don't hardcode a page: probe one page, read its actual age, scale
// the page number by target/actual (age grows roughly linearly with page),
// and probe again. Two or three probes land within a few hours of target.
// ---------------------------------------------------------------------------
export interface AgedSlice {
  pools: Pool[]
  tokens: Map<string, IncludedToken>
  page: number
  probes: number
}

const agedCache = new Map<number, { at: number; data: AgedSlice }>()

async function fetchProxyPage(page: number): Promise<{ pools: Pool[]; tokens: Map<string, IncludedToken> }> {
  // Deep pages are slow (several seconds through the proxy) and a dropped
  // connection here would kill the whole slice, so one retry is built in.
  let res: Response
  try {
    res = await fetch(`${PROXY}/new-pools?page=${page}`, { headers: { Accept: 'application/json' } })
  } catch {
    await new Promise((r) => setTimeout(r, 2000))
    res = await fetch(`${PROXY}/new-pools?page=${page}`, { headers: { Accept: 'application/json' } })
  }
  if (!res.ok) throw new Error(`proxy ${res.status}`)
  const d = (await res.json()) as { data?: Pool[]; included?: IncludedToken[] }
  const tokens = new Map<string, IncludedToken>()
  for (const t of d.included ?? []) tokens.set(t.attributes.address, t)
  return { pools: d.data ?? [], tokens }
}

function medianAgeHours(pools: Pool[]): number {
  if (pools.length === 0) return 0
  const ages = pools
    .map((p) => (Date.now() - new Date(p.attributes.pool_created_at).getTime()) / 3_600_000)
    .sort((a, b) => a - b)
  return ages[Math.floor(ages.length / 2)]
}

export async function fetchAgedSlice(
  targetHours: number,
): Promise<{ slice: AgedSlice } | { error: string }> {
  if (!analystEnabled()) {
    return { error: 'This build has no Analyst proxy configured, so it can only see the newest pools.' }
  }
  const hit = agedCache.get(targetHours)
  if (hit && Date.now() - hit.at < 5 * 60_000) return { slice: hit.data }
  try {
    // ~116 pages per hour of launches at the rate measured 12 Dec 2026
    // (page 100 ≈ 46 min old, page 3,000 ≈ 26 h). Only a starting guess —
    // the probes below correct it from the data itself.
    let page = Math.min(9800, Math.max(50, Math.round(targetHours * 116)))
    let probes = 0
    let current = await fetchProxyPage(page)
    probes++
    for (let i = 0; i < 2; i++) {
      const age = medianAgeHours(current.pools)
      if (age <= 0 || Math.abs(age - targetHours) / targetHours < 0.15) break
      page = Math.min(9800, Math.max(50, Math.round(page * (targetHours / age))))
      current = await fetchProxyPage(page)
      probes++
    }
    // Three consecutive pages ≈ 60 pools from the same slice of time.
    const rest = [await fetchProxyPage(page + 1), await fetchProxyPage(page + 2)]
    const byAddr = new Map<string, Pool>()
    const tokens = new Map<string, IncludedToken>()
    for (const part of [current, ...rest]) {
      for (const p of part.pools) byAddr.set(p.attributes.address, p)
      for (const [k, v] of part.tokens) tokens.set(k, v)
    }
    const pools = [...byAddr.values()].sort(
      (x, y) =>
        new Date(y.attributes.pool_created_at).getTime() -
        new Date(x.attributes.pool_created_at).getTime(),
    )
    if (pools.length === 0) return { error: 'The proxy answered, but that slice came back empty.' }
    const slice: AgedSlice = { pools, tokens, page, probes }
    agedCache.set(targetHours, { at: Date.now(), data: slice })
    return { slice }
  } catch {
    return {
      error:
        'Could not reach the Analyst proxy just now. The live feed above still works keyless — this slice is the only part that needs the proxy.',
    }
  }
}
