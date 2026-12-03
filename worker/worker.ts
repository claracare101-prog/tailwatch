// Tailwatch CoinGecko proxy — Cloudflare Worker (free tier, $0).
// Holds the Analyst API key as a Worker secret (env.CG_API_KEY) and exposes
// only two narrow read-only routes. The key never reaches the browser, is
// never logged, and never appears in any response. See wrangler.toml.

const PRO = 'https://pro-api.coingecko.com/api/v3/onchain'
const ALLOWED_ORIGINS = [
  'https://claracare101-prog.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]
const CACHE_TTL_S = 300

interface Env {
  CG_API_KEY?: string
}

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? ''
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept',
    'Vary': 'Origin',
  }
}

function json(req: Request, status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
  })
}

function isSolanaAddress(a: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(req) })
    }
    if (req.method !== 'GET') {
      return json(req, 405, { error: 'method not allowed' })
    }
    if (url.pathname === '/health') {
      return json(req, 200, { ok: true, analyst: Boolean(env.CG_API_KEY) })
    }
    if (!env.CG_API_KEY) {
      return json(req, 503, { error: 'analyst proxy not configured' })
    }

    let upstream: string | null = null
    if (url.pathname === '/top-holders') {
      const address = url.searchParams.get('address') ?? ''
      if (!isSolanaAddress(address)) {
        return json(req, 400, { error: 'bad address' })
      }
      const n = Math.min(40, Math.max(1, Number(url.searchParams.get('holders') ?? '10') || 10))
      upstream = `${PRO}/networks/solana/tokens/${address}/top_holders?holders=${n}`
    } else if (url.pathname === '/new-pools') {
      const page = Math.min(100, Math.max(1, Number(url.searchParams.get('page') ?? '1') || 1))
      upstream = `${PRO}/networks/solana/new_pools?page=${page}`
    } else {
      return json(req, 404, { error: 'unknown route' })
    }

    // 5-min edge cache when the Cache API exists (Workers runtime); the
    // local test harness runs without it and just skips caching.
    const cache = (globalThis as unknown as { caches?: CacheStorage }).caches?.default
    const cacheKey = new Request(upstream, { method: 'GET' })
    if (cache) {
      const hit = await cache.match(cacheKey)
      if (hit) return new Response(hit.body, { status: hit.status, headers: { ...corsHeaders(req), 'Content-Type': 'application/json' } })
    }
    const res = await fetch(upstream, {
      headers: { Accept: 'application/json', 'x-cg-pro-api-key': env.CG_API_KEY },
    })
    if (!res.ok) {
      // Pass the status through, never the upstream body.
      return json(req, res.status, { error: `coingecko ${res.status}` })
    }
    const body = await res.text()
    const out = new Response(body, {
      status: 200,
      headers: { ...corsHeaders(req), 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${CACHE_TTL_S}` },
    })
    if (cache) await cache.put(cacheKey, out.clone())
    return out
  },
}
