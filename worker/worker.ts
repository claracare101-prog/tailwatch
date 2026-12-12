// Tailwatch CoinGecko proxy + AI Analyst — Cloudflare Worker (free tier, $0).
// Holds its keys as Worker secrets (env.CG_API_KEY + one per LLM provider)
// and exposes only narrow read-only routes. No key ever reaches the
// browser, is ever logged, or ever appears in any response. See wrangler.toml.
//
// /health       GET  -> { ok, analyst, llm }
// /top-holders  GET  -> CoinGecko Pro top_holders (Analyst key server-side)
// /new-pools    GET  -> CoinGecko Pro new_pools pages past 10
// /analyst      POST -> LLM research brief + anomaly flags for a cohort of
//                       live pools. Body: { tokens: TokenSnapshot[] }.
//                       An LLM from the provider chain below reads ONLY
//                       the numbers in the request. Every flag it
//                       returns must cite evidence drawn from those numbers;
//                       the Worker drops any flag whose evidence does not
//                       match the input snapshot, so an unverifiable claim
//                       can never reach the UI. The client re-checks the
//                       evidence a second time against the snapshot it sent.

const PRO = 'https://pro-api.coingecko.com/api/v3/onchain'
// LLM provider chain, tried in order. Every entry was probed live with a
// real JSON brief request before being wired in (12 Dec 2026):
//   Vaaya deepseek-v4-flash:free   200 in 4.5s, valid JSON + flags
//   Vaaya gpt-oss-120b:free        200 in 16.6s, valid JSON
//   EdgeOne @makers/deepseek-v4.1-flash  200 in 8.4s, valid JSON
//   Runcrate gpt-oss-120b / GLM-5.3-Flash: 503 "Free requests are off"
//     on 12 Dec (18/18 live Analyst attempts failed that way) — kept last
//     in case the free tier reopens; the chain no longer depends on it.
// The old chain was two Runcrate models, so one provider switching its
// free tier off killed the feature while /health still said llm:true.
// Providers are independent free tiers ($0, no card); a dead provider is
// skipped, never papered over. Keys are Worker secrets, one per provider;
// an entry whose secret is absent is skipped.
interface LlmProvider {
  name: string
  url: string
  model: string
  keyOf: (env: Env) => string | undefined
}
const LLM_CHAIN: LlmProvider[] = [
  { name: 'Vaaya', url: 'https://vaaya.ai/api/llm/v1/chat/completions', model: 'deepseek/deepseek-v4-flash:free', keyOf: (e) => e.VAAYA_API_KEY },
  { name: 'Vaaya', url: 'https://vaaya.ai/api/llm/v1/chat/completions', model: 'openai/gpt-oss-120b:free', keyOf: (e) => e.VAAYA_API_KEY },
  { name: 'EdgeOne', url: 'https://ai-gateway.edgeone.link/v1/chat/completions', model: '@makers/deepseek-v4.1-flash', keyOf: (e) => e.EDGEONE_API_KEY },
  { name: 'Runcrate', url: 'https://api.runcrate.ai/v1/chat/completions', model: 'openai/gpt-oss-120b', keyOf: (e) => e.LLM_API_KEY },
  { name: 'Runcrate', url: 'https://api.runcrate.ai/v1/chat/completions', model: 'zai-org/GLM-5.3-Flash', keyOf: (e) => e.LLM_API_KEY },
]
const ALLOWED_ORIGINS = [
  'https://claracare101-prog.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]
const CACHE_TTL_S = 300
const MAX_TOKENS = 40
const MAX_BODY_BYTES = 65536
const LLM_TIMEOUT_MS = 20000
// Hard ceiling for the whole chain so a string of hanging providers
// cannot outlive the client's patience; attempts that would start past
// the deadline are skipped and named in the error instead.
const LLM_CHAIN_DEADLINE_MS = 60000

interface Env {
  CG_API_KEY?: string
  LLM_API_KEY?: string
  VAAYA_API_KEY?: string
  EDGEONE_API_KEY?: string
}

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? ''
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept, Content-Type',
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

// ---------------------------------------------------------------------------
// AI Analyst
// ---------------------------------------------------------------------------

// One pool as the LLM sees it. All numbers come from the live GeckoTerminal
// feed / token info the browser already holds — nothing is invented here.
interface TokenSnapshot {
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
  // Quick risk (pool data only) — always present.
  quickScore: number
  quickBand: string
  lpLockedPct: number | null
  // Full 9-factor risk — present when the token detail was opened.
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

interface AnalystFlag {
  tokenAddress: string
  symbol: string
  severity: 'high' | 'medium' | 'low'
  title: string
  claim: string
  evidence: Record<string, number | string>
}

interface AnalystResult {
  brief: string
  flags: AnalystFlag[]
  caveats: string
  model: string
  generatedAt: number
  tokensAnalyzed: number
}

// Evidence keys the LLM is allowed to cite, and how each maps back onto a
// snapshot field. Anything outside this list is dropped — the LLM cannot
// support a claim with a number it was never given.
const EVIDENCE_FIELDS: Record<string, (t: TokenSnapshot) => number | string | null | undefined> = {
  ageMin: (t) => t.ageMin,
  priceUsd: (t) => t.priceUsd,
  liqUsd: (t) => t.liqUsd,
  volH24: (t) => t.volH24,
  ch5: (t) => t.ch5,
  ch1: (t) => t.ch1,
  ch24: (t) => t.ch24,
  buysH24: (t) => t.buysH24,
  sellsH24: (t) => t.sellsH24,
  quickScore: (t) => t.quickScore,
  lpLockedPct: (t) => t.lpLockedPct,
  score: (t) => t.score,
  top10Pct: (t) => t.top10Pct,
  devPct: (t) => t.devPct,
  gtScore: (t) => t.gtScore,
  mint: (t) => t.mint,
  freeze: (t) => t.freeze,
  honeypot: (t) => t.honeypot,
}

function numbersClose(a: number, b: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  if (a === b) return true
  // Purely RELATIVE tolerance (5%) with a negligible epsilon floor.
  // An absolute floor (the old code used $0.01) is WRONG here: new-token
  // prices live at 1e-7..1e-10, so a $0.01 floor would accept a claimed
  // $0.009 as "matching" an actual $0.00000001 — a verification hole the
  // blind jury caught by execution (7 Dec). Never reintroduce it.
  const tol = Math.max(Math.abs(a) * 0.05, 1e-12)
  return Math.abs(a - b) <= tol
}

function validSnapshot(v: unknown): v is TokenSnapshot {
  if (typeof v !== 'object' || v === null) return false
  const t = v as Record<string, unknown>
  if (typeof t.address !== 'string' || !isSolanaAddress(t.address)) return false
  if (typeof t.symbol !== 'string' || t.symbol.length > 32) return false
  if (typeof t.name !== 'string' || t.name.length > 64) return false
  if (typeof t.dex !== 'string' || t.dex.length > 32) return false
  if (typeof t.ageMin !== 'number' || !Number.isFinite(t.ageMin) || t.ageMin < 0) return false
  if (typeof t.quickScore !== 'number' || !Number.isFinite(t.quickScore)) return false
  if (typeof t.quickBand !== 'string' || t.quickBand.length > 16) return false
  for (const k of ['priceUsd', 'liqUsd', 'volH24', 'ch5', 'ch1', 'ch24', 'buysH24', 'sellsH24', 'lpLockedPct']) {
    const n = t[k]
    if (n !== null && n !== undefined && (typeof n !== 'number' || !Number.isFinite(n))) return false
  }
  return true
}

const ANALYST_SYSTEM = [
  'You are the research analyst inside Tailwatch, a live scanner for brand-new Solana tokens.',
  'You are given a JSON array of the newest pools with their live market numbers and transparent risk factors.',
  'Write a short research brief (2-4 short paragraphs) about this cohort: what stands out, where the risk concentrates, and what a careful reader should watch. Then list anomaly flags for individual tokens.',
  'RULES — every one of these is binding:',
  '1. Only use numbers that appear in the input. Never invent a price, percentage, address, or factor value. If a value is null in the input, say it is unknown — do not guess.',
  '2. Every flag MUST cite evidence as key/value pairs using ONLY these keys: ageMin, priceUsd, liqUsd, volH24, ch5, ch1, ch24, buysH24, sellsH24, quickScore, lpLockedPct, score, top10Pct, devPct, gtScore, mint, freeze, honeypot. The evidence values must be copied EXACTLY from the input token.',
  '2b. In the flag title and claim, use ONLY numbers that appear in that flag\'s evidence object, each labelled with what it is (for example "volume $1,082", "liquidity $11,933"). In the brief prose, round numbers the way a person would (prices below $0.0001 in exponential form with 3 significant figures, e.g. $3.68e-7; money to whole dollars) — exact values belong in flag evidence, not in sentences. Write field names in plain English in the brief, titles and claims (say "liquidity", "5-minute change", "LP locked" — never the raw JSON keys like liqUsd, ch5 or lpLockedPct). Never write a bare or rounded number that is not in the evidence — writing "11k volume" when the evidence says volume is $1,082 and liquidity is $11,933 is WRONG even though 11,933 appears somewhere in the input.',
  '3. Flag only genuine anomalies visible in the data (for example: LP mostly unlocked + high holder concentration + large dev bag on the same token; a violent 5-minute pump on almost no liquidity; volume far above the cohort while risk is High; mint or freeze still active on a minutes-old token). Do not flag a token just for being new or small.',
  '4. Severity: high = two or more red factors coincide on one token; medium = one strong red factor plus unusual market action; low = worth watching, single weak signal.',
  '5. The brief must name the cohort size and the data window, and must end with one sentence stating what the brief does NOT prove (a low score is not safety; a flag is not a verdict).',
  '6. Reply with JSON ONLY, no markdown, no extra text, matching this shape exactly:',
  '{"brief": "...", "flags": [{"tokenAddress": "...", "symbol": "...", "severity": "high|medium|low", "title": "...", "claim": "...", "evidence": {"lpLockedPct": 0, "top10Pct": 100}}], "caveats": "..."}',
  '7. At most 8 flags. If nothing is anomalous, return an empty flags array and say so in the brief.',
].join('\n')

// 5-min in-memory cache keyed by a hash of the request payload, so
// re-clicking the same cohort does not burn another LLM call.
const analystCache = new Map<string, { at: number; data: AnalystResult }>()

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Numbers that may appear in a flag's title/claim without matching an
// evidence value: timeframe and counting constants ("5-minute", "24h",
// "top 10", "30 pools"). Everything else must match an evidence value.
const CLAIM_NUMBER_ALLOWLIST = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 24, 30, 60, 100])

// Extract the numbers from a claim/title ("$11k" -> 11000, "1,082" -> 1082,
// "5-minute" -> 5). Returns them as plain numbers.
export function claimNumbers(text: string): number[] {
  const out: number[] = []
  const re = /\$?\s*(\d[\d,]*\.?\d*)\s*([kKmM])?\b/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    let n = Number(m[1].replace(/,/g, ''))
    if (!Number.isFinite(n)) continue
    if (m[2]) n *= m[2].toLowerCase() === 'k' ? 1_000 : 1_000_000
    out.push(n)
  }
  return out
}

// A flag's prose must not contain a number that matches nothing it cited:
// that is how a wrong claim ("11k volume" when volume is $1,082 and
// liquidity is $11,933) slips past value-matching. Numbers in the
// allowlist (timeframes, counts) are exempt.
function claimNumbersGrounded(title: string, claim: string, evidence: Record<string, number | string>): boolean {
  const values = Object.values(evidence).filter((v): v is number => typeof v === 'number')
  for (const n of claimNumbers(`${title} ${claim}`)) {
    if (CLAIM_NUMBER_ALLOWLIST.has(n)) continue
    if (values.some((v) => numbersClose(n, v) || numbersClose(Math.abs(n), Math.abs(v)))) continue
    return false
  }
  return true
}

function validateAnalystOutput(raw: unknown, snapshots: Map<string, TokenSnapshot>, modelUsed: string): AnalystResult | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (typeof o.brief !== 'string' || o.brief.trim().length < 40 || o.brief.length > 3000) return null
  if (typeof o.caveats !== 'string' || o.caveats.length > 600) return null
  if (!Array.isArray(o.flags)) return null
  const flags: AnalystFlag[] = []
  for (const f of o.flags.slice(0, 8)) {
    if (typeof f !== 'object' || f === null) continue
    const fo = f as Record<string, unknown>
    if (typeof fo.tokenAddress !== 'string') continue
    const snap = snapshots.get(fo.tokenAddress)
    if (!snap) continue // flag references a token that was not in the input
    if (typeof fo.symbol !== 'string' || typeof fo.title !== 'string' || typeof fo.claim !== 'string') continue
    if (fo.title.length > 120 || fo.claim.length > 500) continue
    if (fo.severity !== 'high' && fo.severity !== 'medium' && fo.severity !== 'low') continue
    if (typeof fo.evidence !== 'object' || fo.evidence === null) continue
    // Evidence grounding: keep only entries whose key is allowed AND whose
    // value matches the input snapshot. A flag with fewer than TWO surviving
    // evidence entries is dropped — a claim that rests on a single number
    // (or on numbers that were all wrong) is not allowed to survive just
    // because one field happened to match. An unverifiable claim never
    // reaches the UI.
    const evidence: Record<string, number | string> = {}
    for (const [k, v] of Object.entries(fo.evidence as Record<string, unknown>)) {
      const getter = EVIDENCE_FIELDS[k]
      if (!getter) continue
      const actual = getter(snap)
      if (actual === null || actual === undefined) continue
      if (typeof v === 'number' && typeof actual === 'number' && numbersClose(v, actual)) {
        evidence[k] = v
      } else if (typeof v === 'string' && typeof actual === 'string' && v === actual) {
        evidence[k] = v
      }
    }
    if (Object.keys(evidence).length < 2) continue
    // Prose check: every number in the title/claim must be grounded in the
    // cited evidence (or be a timeframe/count constant). A claim that says
    // "11k volume" while the evidence says volume $1,082 is dropped even
    // though every cited VALUE matches — the claim itself was wrong.
    if (!claimNumbersGrounded(fo.title, fo.claim, evidence)) continue
    flags.push({
      tokenAddress: snap.address,
      symbol: snap.symbol,
      severity: fo.severity,
      title: fo.title,
      claim: fo.claim,
      evidence,
    })
  }
  return {
    brief: o.brief.trim(),
    flags,
    caveats: o.caveats.trim(),
    model: modelUsed,
    generatedAt: Date.now(),
    tokensAnalyzed: snapshots.size,
  }
}

async function handleAnalyst(req: Request, env: Env): Promise<Response> {
  const providers = LLM_CHAIN.filter((pr) => pr.keyOf(env))
  if (providers.length === 0) {
    return json(req, 503, { error: 'ai analyst not configured' })
  }
  const len = Number(req.headers.get('content-length') ?? '0')
  if (len > MAX_BODY_BYTES) {
    return json(req, 413, { error: 'payload too large' })
  }
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json(req, 400, { error: 'invalid json' })
  }
  if (typeof body !== 'object' || body === null || !Array.isArray((body as Record<string, unknown>).tokens)) {
    return json(req, 400, { error: 'tokens array required' })
  }
  const rawTokens = (body as Record<string, unknown>).tokens as unknown[]
  if (rawTokens.length < 1 || rawTokens.length > MAX_TOKENS) {
    return json(req, 400, { error: `tokens must be 1-${MAX_TOKENS}` })
  }
  const snapshots = new Map<string, TokenSnapshot>()
  for (const t of rawTokens) {
    if (!validSnapshot(t)) return json(req, 400, { error: 'invalid token snapshot' })
    snapshots.set(t.address, t)
  }
  const payloadText = JSON.stringify([...snapshots.values()])
  const key = await sha256Hex(payloadText)
  const cached = analystCache.get(key)
  if (cached && Date.now() - cached.at < CACHE_TTL_S * 1000) {
    return json(req, 200, cached.data)
  }

  // Walk the provider chain in order. Each model gets at most two
  // attempts: a transient failure (429/5xx/network/timeout) is retried
  // once after a short pause, a bad/empty/non-JSON reply gets one repair
  // attempt with the shape restated. A config-style 4xx (401/404 — the
  // model or key is wrong, retrying cannot help) moves straight on.
  // The whole walk is bounded by LLM_CHAIN_DEADLINE_MS; every provider
  // that failed is named in the final error so a dead chain is visible
  // as a dead chain, not as one model's status code.
  const failures: string[] = []
  const deadline = Date.now() + LLM_CHAIN_DEADLINE_MS
  for (const provider of providers) {
    const label = `${provider.model} (${provider.name})`
    let lastErr = ''
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = deadline - Date.now()
      if (remaining < 3000) {
        lastErr = 'skipped, chain deadline reached'
        break
      }
      const userContent =
        attempt === 0 || lastErr.startsWith('llm ')
          ? `Cohort: ${snapshots.size} newest Solana pools (live data, ${new Date().toISOString()}).\n${payloadText}`
          : `Your previous reply was not valid JSON in the required shape. Reply again with JSON ONLY in exactly this shape: {"brief": "...", "flags": [{"tokenAddress": "...", "symbol": "...", "severity": "high|medium|low", "title": "...", "claim": "...", "evidence": {...}}], "caveats": "..."}. Same cohort:\n${payloadText}`
      let res: Response
      try {
        res = await fetch(provider.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${provider.keyOf(env)}`,
          },
          body: JSON.stringify({
            model: provider.model,
            temperature: 0.2,
            max_tokens: 3000,
            messages: [
              { role: 'system', content: ANALYST_SYSTEM },
              { role: 'user', content: userContent },
            ],
          }),
          signal: AbortSignal.timeout(Math.min(LLM_TIMEOUT_MS, remaining)),
        })
      } catch (e) {
        lastErr = e instanceof Error && e.name === 'TimeoutError' ? 'llm timeout' : 'llm request failed'
        if (attempt === 0) await new Promise((r) => setTimeout(r, 800))
        continue
      }
      if (!res.ok) {
        lastErr = `llm ${res.status}`
        // Drain the body so the connection can be reused; never surface it
        // (upstream errors can echo request details).
        await res.text().catch(() => '')
        if (res.status !== 429 && res.status < 500) break // config error: next provider
        if (attempt === 0) await new Promise((r) => setTimeout(r, 800))
        continue
      }
      let data: unknown
      try {
        data = await res.json()
      } catch {
        lastErr = 'llm bad json'
        continue
      }
      const content = (data as { choices?: Array<{ message?: { content?: string } }> })?.choices?.[0]?.message?.content
      if (typeof content !== 'string' || content.trim().length === 0) {
        lastErr = 'llm empty reply'
        continue
      }
      // Strip a possible code fence; the model was told JSON-only, but be safe.
      const cleaned = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
      let parsed: unknown
      try {
        parsed = JSON.parse(cleaned)
      } catch {
        lastErr = 'analyst output not json'
        continue
      }
      const validated = validateAnalystOutput(parsed, snapshots, label)
      if (!validated) {
        lastErr = 'analyst output failed validation'
        continue
      }
      analystCache.set(key, { at: Date.now(), data: validated })
      return json(req, 200, validated)
    }
    failures.push(`${label}: ${lastErr || 'failed'}`)
  }
  return json(req, 502, { error: `ai analyst unavailable — every model in the chain failed (${failures.join('; ')})` })
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(req) })
    }
    if (url.pathname === '/analyst') {
      if (req.method !== 'POST') return json(req, 405, { error: 'method not allowed' })
      return handleAnalyst(req, env)
    }
    if (req.method !== 'GET') {
      return json(req, 405, { error: 'method not allowed' })
    }
    if (url.pathname === '/health') {
      const llmProviders = LLM_CHAIN.filter((pr) => pr.keyOf(env)).length
      return json(req, 200, {
        ok: true,
        analyst: Boolean(env.CG_API_KEY),
        llm: llmProviders > 0,
        llmProviders,
      })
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
      // Deep pages are the point of this route: the keyless plan stops at
      // page 10 (minutes old), while a 24h-old pool sits around page
      // ~3,000 and a 72h-old one near ~9,000 at current launch rates
      // (measured 12 Dec: page 100 ≈ 46 min old). The old cap of 100
      // silently clamped every aged-slice request back to <1h pools.
      const page = Math.min(10000, Math.max(1, Number(url.searchParams.get('page') ?? '1') || 1))
      upstream = `${PRO}/networks/solana/new_pools?page=${page}&include=base_token`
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

// Named exports for unit-testing the validator in Node (the default export
// is the fetch handler). The shipped bundle includes them; they are never
// called from the Worker itself.
export { numbersClose, validateAnalystOutput }
