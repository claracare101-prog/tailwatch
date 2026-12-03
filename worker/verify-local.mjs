// Local verification for worker.ts — runs the Worker fetch handler in Node
// against the REAL Pro API. The Analyst key is read from
// ~/workspace/solana-longtail/.env (CG_API_KEY, mode 600, outside the repo)
// and is NEVER printed, logged, or written anywhere.
// Usage: node verify-local.mjs   (needs network + the .env file)
import fs from 'node:fs'
import worker from '/tmp/worker-test.mjs' // build first: see below
const envFile = fs.readFileSync('/home/hatch/workspace/solana-longtail/.env', 'utf8')
const kv = Object.fromEntries(envFile.split('\n').filter(Boolean).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)] }))
const CG = kv.CG_API_KEY
if (!CG) { console.log('NO CG_API_KEY in .env'); process.exit(1) }
console.log('key length:', CG.length, '(value never printed)')
const env = { CG_API_KEY: CG }
const call = async (path, e = env) => {
  const r = await worker.fetch(new Request('https://proxy.test' + path), e)
  const t = await r.text()
  let j = null; try { j = JSON.parse(t) } catch {}
  return { status: r.status, body: j }
}
console.log('health:', JSON.stringify(await call('/health')))
console.log('health-nokey:', JSON.stringify(await call('/health', {})))
console.log('bad-addr:', JSON.stringify(await call('/top-holders?address=nope')))
const th = await call('/top-holders?address=5vsWkbXx6UTdfiMHBAkdabdZBQ2smWDYMdTstBFyzfKw&holders=10')
const holders = th.body?.data?.attributes?.holders ?? []
console.log('top-holders:', th.status, 'n=', holders.length, 'top10pct=', holders.slice(0, 10).reduce((s, h) => s + Number(h.percentage || 0), 0).toFixed(2))
const np = await call('/new-pools?page=2600')
console.log('new-pools p2600:', np.status, 'pools=', np.body?.data?.length ?? np.body?.error ?? null)
