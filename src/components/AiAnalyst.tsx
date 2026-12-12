// AI Analyst tab — the LLM reads the live feed and writes a research brief
// + anomaly flags, each flag citing the exact numbers it is based on.
// Additive tab: it only reads the feed state, it never changes the feed,
// the watchlist, or the Long Tail submission flow.

import { useMemo, useState } from 'react'
import {
  analystEnabled,
  cohortSnapshots,
  requestAnalystBrief,
  type AnalystResult,
  type TokenSnapshot,
} from '../lib/aiAnalyst'
import type { IncludedToken, Pool } from '../lib/gecko'
import { fmtAge, fmtUsd } from '../lib/format'
import { quickRisk } from '../lib/risk'
import { AnalystResultView } from './AnalystResult'

export function AiAnalyst({
  pools,
  tokens,
  onOpenToken,
}: {
  pools: Pool[]
  tokens: Map<string, IncludedToken>
  onOpenToken: (tokenAddress: string) => void
}) {
  const [result, setResult] = useState<AnalystResult | null>(null)
  const [snapshots, setSnapshots] = useState<TokenSnapshot[]>([])
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [error, setError] = useState('')

  const stats = useMemo(() => {
    const n = pools.length
    const bands = { Low: 0, Moderate: 0, High: 0, Extreme: 0 }
    let totalVol = 0
    const liqs: number[] = []
    for (const p of pools) {
      bands[quickRisk(p).band]++
      totalVol += Number(p.attributes.volume_usd.h24 ?? 0)
      const l = Number(p.attributes.reserve_in_usd ?? NaN)
      if (Number.isFinite(l)) liqs.push(l)
    }
    liqs.sort((x, y) => x - y)
    const medianLiq = liqs.length ? liqs[Math.floor(liqs.length / 2)] : 0
    return { n, bands, totalVol, medianLiq }
  }, [pools])

  const generate = async () => {
    setStatus('loading')
    setError('')
    try {
      const snaps = cohortSnapshots(pools, tokens, 30)
      if (snaps.length === 0) throw new Error('The live feed is empty right now — wait for pools to load, then try again.')
      const r = await requestAnalystBrief(snaps)
      setSnapshots(snaps)
      setResult(r)
      setStatus('idle')
    } catch (e) {
      setStatus('error')
      setError(e instanceof Error ? e.message : 'AI Analyst failed.')
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <section className="rounded-xl border border-line bg-panel p-5">
        <h2 className="text-xl font-bold text-txt">AI Analyst</h2>
        <p className="mt-2 text-sm leading-relaxed text-mut">
          A real language model reads the live feed — the {stats.n} newest pools, their prices,
          liquidity, volume, price moves and risk scores — and writes a research brief plus
          anomaly flags. It sees only the numbers in front of you: every flag cites the exact
          values it is based on, and the app re-checks those values against the data the model
          was given before showing them. If a claim cannot be verified from the data, it is
          labelled as unverified, never presented as a fact.
        </p>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-lg border border-line bg-panel2 p-3 text-center">
            <div className="font-mono text-sm font-bold text-txt">{stats.n}</div>
            <div className="text-xs text-mut">pools in feed</div>
          </div>
          <div className="rounded-lg border border-line bg-panel2 p-3 text-center">
            <div className="font-mono text-sm font-bold text-txt">
              {pools.length ? fmtAge(pools[0].attributes.pool_created_at) : '—'}
            </div>
            <div className="text-xs text-mut">newest pool</div>
          </div>
          <div className="rounded-lg border border-line bg-panel2 p-3 text-center">
            <div className="font-mono text-sm font-bold text-txt">{fmtUsd(stats.medianLiq)}</div>
            <div className="text-xs text-mut">median liquidity</div>
          </div>
          <div className="rounded-lg border border-line bg-panel2 p-3 text-center">
            <div className="font-mono text-sm font-bold text-txt">{fmtUsd(stats.totalVol)}</div>
            <div className="text-xs text-mut">total volume 24h</div>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          {(['Low', 'Moderate', 'High', 'Extreme'] as const).map((b) => (
            <span key={b} className="rounded-full border border-line bg-panel2 px-2.5 py-1 text-mut">
              {b}: <span className="font-mono font-semibold text-txt">{stats.bands[b]}</span>
            </span>
          ))}
          <span className="rounded-full border border-line bg-panel2 px-2.5 py-1 text-mut">
            quick risk · pool data only
          </span>
        </div>
        <div className="mt-4">
          {!analystEnabled() ? (
            <p className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
              AI Analyst is not configured in this build — the proxy URL was not set at build
              time. The rest of Tailwatch still works.
            </p>
          ) : (
            <button
              onClick={generate}
              disabled={status === 'loading' || pools.length === 0}
              className="rounded-lg bg-lime px-4 py-2 text-sm font-bold text-ink hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {status === 'loading'
                ? 'Reading the live feed… (the model usually takes ~10s)'
                : result
                  ? 'Regenerate brief from the latest feed'
                  : '✦ Generate AI brief — reads the 30 newest pools'}
            </button>
          )}
          <p className="mt-2 text-[11px] text-dim">
            The model reads the 30 newest pools. It cannot see your watchlist, your wallet, or
            anything outside this feed. One brief costs one LLM call (free tier, server-side key).
          </p>
        </div>
      </section>

      {status === 'error' && (
        <section className="rounded-xl border border-rose-500/50 bg-rose-500/10 p-4 text-sm">
          <strong className="text-rose-300">AI Analyst failed:</strong>{' '}
          <span className="text-txt">{error}</span>{' '}
          <button className="font-semibold underline" onClick={generate}>
            Try again
          </button>{' '}
          — no brief was faked in its place.
        </section>
      )}

      {result && (
        <section className="rounded-xl border border-line bg-panel p-5">
          <AnalystResultView result={result} snapshots={snapshots} onOpenToken={onOpenToken} />
        </section>
      )}

      <section className="rounded-xl border border-line bg-panel p-5">
        <h3 className="font-bold text-txt">How the Analyst works — and its limits</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-mut">
          <li>
            The browser sends a compact snapshot (address, symbol, age, price, liquidity,
            volume, price changes, quick risk) of the 30 newest pools to the Tailwatch proxy
            Worker. The Worker calls a language model from a free-tier provider chain
            (DeepSeek V4 Flash first, then gpt-oss-120b and two further fallbacks on
            independent providers) with that snapshot and nothing else. If a provider is
            down, the next one is tried; the brief names the model that actually wrote it.
          </li>
          <li>
            The model must answer in strict JSON: a brief, up to 8 flags, and a caveats line.
            The Worker drops any flag that references a token it was not given, or whose cited
            evidence does not match the snapshot — and the browser verifies every surviving
            flag a second time before rendering it.
          </li>
          <li>
            The brief is a single-point snapshot: pools are minutes old, prices move, and the
            feed refreshes every 30 seconds. A flag that was true when the model read the data
            can be stale a minute later — that is why each flag carries its evidence and its
            verification badge.
          </li>
          <li>
            The Analyst does not predict prices and does not call anything safe. Its job is to
            point at the few tokens in a fast-moving cohort that deserve a closer look — then
            you open the token and judge the full 9-factor score yourself.
          </li>
        </ul>
        <p className="mt-3 text-[11px] text-dim">Data by CoinGecko API · Models: free-tier provider chain via the Tailwatch Worker</p>
      </section>
    </div>
  )
}
