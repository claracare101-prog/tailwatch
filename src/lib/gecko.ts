// Tailwatch data layer — CoinGecko onchain data via the keyless GeckoTerminal API
// (https://api.geckoterminal.com). No API key anywhere in this app, by design:
// a leaked key is a disqualification in the Long Tail hackathon, and every
// endpoint used here works keyless (verified by probe, 2–3 Dec 2026).
//
// Rate budget: assume ~30 req/min on the free tier. All fetches go through a
// single queue that spaces requests >= 2s apart; token info is cached 5 min;
// the watchlist alert poll batches up to 30 tokens into ONE multi-token call.

const BASE = 'https://api.geckoterminal.com/api/v2'
export const NETWORK = 'solana'

// ---------------------------------------------------------------------------
// Rate-limited fetch queue (1 request per 2s, FIFO). Every GeckoTerminal
// call in the app goes through `gt()` so the budget is enforced in one place.
// ---------------------------------------------------------------------------
let lastCall = 0
let queue: Promise<unknown> = Promise.resolve()

function gt<T>(path: string): Promise<T> {
  const run = queue.then(async () => {
    // Retries with exponential back-off: the free tier 429s under load,
    // and a 429 response carries no CORS headers, so the browser logs a
    // console error for a call that would have succeeded a few seconds
    // later. Retrying inside the queue (3 attempts, delays doubling)
    // keeps the UI (and the console) quieter without ever hammering
    // the API. A 429 also sets a 30s global gate (lastCall) so the
    // whole queue backs off, not just the one call.
    let lastErr: unknown = null
    for (let attempt = 0; attempt < 3; attempt++) {
      const wait = 2000 - (Date.now() - lastCall)
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))
      lastCall = Date.now()
      try {
        const res = await fetch(`${BASE}${path}`, {
          headers: { Accept: 'application/json' },
        })
        if (res.status === 429) {
          // Back off hard on a rate limit; retry with a doubling delay.
          lastCall = Date.now() + 30_000
          lastErr = new Error('Rate limited by CoinGecko (429). Retrying shortly.')
          await new Promise((r) => setTimeout(r, 5000 * 2 ** attempt))
          continue
        }
        if (!res.ok) throw new Error(`GeckoTerminal ${res.status} on ${path}`)
        return (await res.json()) as T
      } catch (e) {
        lastErr = e
        if (attempt < 2 && e instanceof TypeError) {
          // Network-level failure (offline / reset) — retry, doubling.
          await new Promise((r) => setTimeout(r, 3000 * 2 ** attempt))
          continue
        }
        throw e
      }
    }
    throw lastErr
  })
  // Keep the chain alive even if one call fails, so later calls still run.
  queue = run.catch(() => undefined)
  return run
}

// ---------------------------------------------------------------------------
// Types (subset of the GeckoTerminal response shapes we actually use)
// ---------------------------------------------------------------------------
export interface PoolAttrs {
  address: string
  name: string
  pool_created_at: string
  base_token_price_usd: string | null
  fdv_usd: string | null
  market_cap_usd: string | null
  reserve_in_usd: string | null
  volume_usd: { m5: string; m15: string; m30: string; h1: string; h6: string; h24: string }
  price_change_percentage: { m5: string; m15: string; m30: string; h1: string; h6: string; h24: string }
  transactions: {
    h24: { buys: number; sells: number; buyers: number; sellers: number }
    m5: { buys: number; sells: number }
  }
  locked_liquidity_percentage: string | null
  launchpad_details: {
    graduation_percentage: number | null
    completed: boolean
    completed_at: string | null
    migrated_destination_pool_address: string | null
  } | null
}

export interface Pool {
  id: string
  attributes: PoolAttrs
  relationships: {
    base_token: { data: { id: string } }
    quote_token: { data: { id: string } }
    dex: { data: { id: string } }
  }
}

export interface IncludedToken {
  id: string
  attributes: {
    address: string
    name: string
    symbol: string
    decimals: number
    image_url: string | null
    coingecko_coin_id: string | null
  }
}

export interface TokenInfoAttrs {
  address: string
  name: string
  symbol: string
  decimals: number
  image_url: string | null
  coingecko_coin_id: string | null
  websites: string[]
  telegram_handle: string | null
  twitter_handle: string | null
  description: string | null
  gt_score: number | null
  gt_score_details: { pool: number; transaction: number; creation: number; info: number; holders: number } | null
  gt_verified: boolean
  holders: {
    count: number | null
    distribution_percentage: {
      top_10: string | null
      '11_20': string | null
      '21_40': string | null
      rest: string | null
    } | null
    last_updated: string | null
  }
  mint_authority: 'yes' | 'no' | 'unknown' | null
  freeze_authority: 'yes' | 'no' | 'unknown' | null
  is_honeypot: 'yes' | 'no' | 'unknown' | null
  developer_address: string | null
  developer_holding_percentage: string | null
  launchpad_details: PoolAttrs['launchpad_details']
}

export interface MultiTokenAttrs {
  address: string
  name: string
  symbol: string
  price_usd: string | null
  fdv_usd: string | null
  market_cap_usd: string | null
  volume_usd: { h24: string }
  total_reserve_in_usd: string | null
}

export type OhlcvRow = [number, number, number, number, number, number] // ts, o, h, l, c, vol

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------
interface NewPoolsResp {
  data: Pool[]
  included?: IncludedToken[]
  meta?: { page: { total: number } }
}

export async function fetchNewPools(page = 1): Promise<{ pools: Pool[]; tokens: Map<string, IncludedToken> }> {
  const json = await gt<NewPoolsResp>(
    `/networks/${NETWORK}/new_pools?page=${page}&include=base_token`,
  )
  const tokens = new Map<string, IncludedToken>()
  for (const t of json.included ?? []) tokens.set(t.attributes.address, t)
  return { pools: json.data ?? [], tokens }
}

export async function fetchPool(address: string): Promise<{ pool: Pool; token: IncludedToken | null }> {
  const json = await gt<{ data: Pool; included?: IncludedToken[] }>(
    `/networks/${NETWORK}/pools/${address}?include=base_token`,
  )
  return { pool: json.data, token: json.included?.[0] ?? null }
}

// Token info is cached 5 min per address — the detail panel and the risk
// score both read it, and the feed never refetches an address it already has.
const infoCache = new Map<string, { at: number; data: TokenInfoAttrs }>()
export async function fetchTokenInfo(address: string): Promise<TokenInfoAttrs> {
  const hit = infoCache.get(address)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.data
  const json = await gt<{ data: { attributes: TokenInfoAttrs } }>(
    `/networks/${NETWORK}/tokens/${address}/info`,
  )
  infoCache.set(address, { at: Date.now(), data: json.data.attributes })
  return json.data.attributes
}

// One call for up to 30 tokens — used by the watchlist alert poll.
export async function fetchTokensMulti(addresses: string[]): Promise<MultiTokenAttrs[]> {
  if (addresses.length === 0) return []
  const chunks: MultiTokenAttrs[][] = []
  for (let i = 0; i < addresses.length; i += 30) {
    const slice = addresses.slice(i, i + 30)
    const json = await gt<{ data: { attributes: MultiTokenAttrs }[] }>(
      `/networks/${NETWORK}/tokens/multi/${slice.join(',')}`,
    )
    chunks.push(json.data.map((d) => d.attributes))
  }
  return chunks.flat()
}

export type Timeframe = 'minute' | 'hour' | 'day'
export async function fetchOhlcv(
  poolAddress: string,
  timeframe: Timeframe,
  aggregate = 1,
  limit = 120,
): Promise<OhlcvRow[]> {
  const json = await gt<{
    data: { attributes: { ohlcv_list: OhlcvRow[] } }
  }>(
    `/networks/${NETWORK}/pools/${poolAddress}/ohlcv/${timeframe}?aggregate=${aggregate}&limit=${limit}&currency=usd`,
  )
  return json.data.attributes.ohlcv_list ?? []
}

// ---------------------------------------------------------------------------
// Helpers shared by the UI
// ---------------------------------------------------------------------------
export function baseTokenAddress(pool: Pool): string {
  return pool.relationships.base_token.data.id.replace(/^solana_/, '')
}

export function dexName(pool: Pool): string {
  return pool.relationships.dex?.data?.id ?? 'unknown dex'
}

export function poolAgeMs(pool: Pool): number {
  return Date.now() - new Date(pool.attributes.pool_created_at).getTime()
}
