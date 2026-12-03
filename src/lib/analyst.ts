// Analyst-plan data via the Tailwatch proxy Worker — live top-holders in
// the app, key server-side. The CoinGecko Analyst key NEVER reaches the
// browser: the app only talks to the Worker URL set at build time via
// VITE_ANALYST_PROXY. If the proxy is unset (or any call fails), every
// function here returns null and the UI falls back to the keyless
// token-info distribution it already shows — the app never breaks.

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
