import { useEffect, useMemo, useState } from 'react'
import { baseTokenAddress, dexName, type IncludedToken, type Pool } from '../lib/gecko'
import { fetchAgedSlice, type AgedSlice as Slice } from '../lib/analyst'
import { fmtAge, fmtPct, fmtPrice, fmtUsd, shortAddr } from '../lib/format'
import { quickRisk } from '../lib/risk'
import { RiskBadge } from './RiskPanel'

// Pools that are a day or three old. The keyless feed can only see the
// newest minutes of launches; this slice pages thousands deep through the
// Analyst proxy to where yesterday's pools actually are. That window is
// the one our backtest could validate — and the one where most pools have
// already gone quiet, which is itself the signal worth showing.
const TARGETS = [
  { hours: 24, label: '≈24h old' },
  { hours: 48, label: '≈48h old' },
  { hours: 72, label: '≈72h old' },
] as const

export function AgedSlice({
  watchedAddrs,
  selectedAddr,
  onOpen,
  onToggleWatch,
  onTokens,
}: {
  watchedAddrs: Set<string>
  selectedAddr: string | null
  onOpen: (pool: Pool, token: IncludedToken | null) => void
  onToggleWatch: (pool: Pool, token: IncludedToken | null) => void
  onTokens: (tokens: Map<string, IncludedToken>) => void
}) {
  const [target, setTarget] = useState<number>(24)
  const [slice, setSlice] = useState<Slice | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [aliveOnly, setAliveOnly] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    fetchAgedSlice(target).then((r) => {
      if (cancelled) return
      setLoading(false)
      if ('error' in r) {
        setError(r.error)
        setSlice(null)
      } else {
        setSlice(r.slice)
        onTokens(r.slice.tokens)
      }
    })
    return () => {
      cancelled = true
    }
    // onTokens is a stable merge in App; refetch only when the target moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, reload])

  const rows = useMemo(() => {
    if (!slice) return []
    const list = slice.pools.filter(
      (p) => !aliveOnly || Number(p.attributes.volume_usd.h1 ?? 0) > 0,
    )
    // Survivors first (traded in the last hour), then deepest liquidity.
    // At 24h the survivor count is often zero — that emptiness is the
    // finding, so the full slice stays visible by default.
    return [...list].sort((x, y) => {
      const ax = Number(x.attributes.volume_usd.h1 ?? 0) > 0 ? 1 : 0
      const ay = Number(y.attributes.volume_usd.h1 ?? 0) > 0 ? 1 : 0
      if (ax !== ay) return ay - ax
      return Number(y.attributes.reserve_in_usd ?? 0) - Number(x.attributes.reserve_in_usd ?? 0)
    })
  }, [slice, aliveOnly])

  const alive = slice
    ? slice.pools.filter((p) => Number(p.attributes.volume_usd.h1 ?? 0) > 0).length
    : 0
  const oldest = slice?.pools[slice.pools.length - 1]
  const youngest = slice?.pools[0]

  return (
    <section>
      <div className="rounded-xl border border-line bg-panel p-4">
        <h2 className="font-bold text-txt">A day old, still standing?</h2>
        <p className="mt-1 text-sm leading-relaxed text-mut">
          The live feed only reaches the newest minutes of launches — that is
          all the keyless plan allows. These pools are yesterday&apos;s and
          the day before&apos;s, paged in through the CoinGecko Analyst
          proxy. Most of them have already gone quiet: in our backtest, 90 of
          92 pools aged 36h+ had zero trades in 24 hours. The ones still
          trading a day later are the short list worth a second look — but
          remember a Low score at this age was not a safety verdict (about 1
          in 5 still collapsed within the next day).
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {TARGETS.map((t) => (
            <button
              key={t.hours}
              onClick={() => setTarget(t.hours)}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                target === t.hours
                  ? 'bg-lime text-ink'
                  : 'border border-line bg-panel2 text-mut hover:text-txt'
              }`}
            >
              {t.label}
            </button>
          ))}
          <label className="ml-auto flex cursor-pointer items-center gap-2 text-sm text-mut">
            <input
              type="checkbox"
              checked={aliveOnly}
              onChange={(e) => setAliveOnly(e.target.checked)}
              className="accent-lime"
            />
            Still trading only
          </label>
        </div>
        {slice && !loading && (
          <p className="mt-3 font-mono text-[11px] text-dim">
            {slice.pools.length} pools · created {oldest ? fmtAge(oldest.attributes.pool_created_at) : '—'} to{' '}
            {youngest ? fmtAge(youngest.attributes.pool_created_at) : '—'} · {alive} traded in the last hour · Analyst page {slice.page.toLocaleString()}
          </p>
        )}
      </div>

      {loading && (
        <div className="mt-3 rounded-xl border border-line bg-panel p-6 text-center text-sm text-mut">
          Paging back through yesterday&apos;s launches…
        </div>
      )}
      {!loading && error && (
        <div className="mt-3 rounded-xl border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm">
          {error}{' '}
          <button
            className="font-semibold underline"
            onClick={() => setReload((n) => n + 1)}
          >
            Try again
          </button>
        </div>
      )}
      {!loading && slice && rows.length === 0 && (
        <div className="mt-3 rounded-xl border border-line bg-panel p-6 text-center text-sm text-mut">
          Nothing in this slice traded in the last hour. Untick “Still
          trading only” to see the full slice, dead pools included.
        </div>
      )}

      <div className="mt-3 space-y-2">
        {rows.map((p) => {
          const t = slice?.tokens.get(baseTokenAddress(p)) ?? null
          const a = p.attributes
          const q = quickRisk(p)
          const watched = watchedAddrs.has(baseTokenAddress(p))
          const ch24 = Number(a.price_change_percentage.h24)
          return (
            <div
              key={a.address}
              onClick={() => onOpen(p, t)}
              className={`w-full cursor-pointer rounded-xl border p-3 text-left transition-colors ${
                selectedAddr === a.address
                  ? 'border-lime bg-panel2'
                  : 'border-line bg-panel hover:border-line2'
              }`}
            >
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-bold text-txt">
                      {t?.attributes.name ?? a.name.split(' / ')[0]}
                    </span>
                    <span className="shrink-0 text-xs text-mut">{t?.attributes.symbol ?? ''}</span>
                    {watched && <span className="shrink-0 text-xs text-amber-300">★</span>}
                  </div>
                  <div className="font-mono text-[11px] text-dim">
                    {fmtAge(a.pool_created_at)} old · {dexName(p)} · {shortAddr(baseTokenAddress(p))}
                    {Number(a.volume_usd.h1 ?? 0) > 0 && (
                      <span className="text-emerald-300"> · traded last hour</span>
                    )}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="font-mono text-sm font-semibold text-txt">
                    {fmtPrice(a.base_token_price_usd)}
                  </div>
                  <div className="font-mono text-[11px] text-mut">
                    Liq {fmtUsd(a.reserve_in_usd)} · Vol {fmtUsd(a.volume_usd.h24)}
                  </div>
                </div>
                <div
                  className={`hidden w-[74px] shrink-0 text-right font-mono text-xs sm:block ${
                    ch24 >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  24h {fmtPct(ch24)}
                </div>
                <div
                  className="shrink-0"
                  title="Quick risk — pool data only (LP lock, liquidity, age). Open the token for the full 9-factor score."
                >
                  <RiskBadge score={q.score} band={q.band} />
                  <div className="mt-0.5 text-center text-[10px] text-dim">quick</div>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    onToggleWatch(p, t)
                  }}
                  className={`shrink-0 rounded-lg border px-2 py-1 text-xs font-semibold ${
                    watched
                      ? 'border-amber-500/60 text-amber-300'
                      : 'border-line text-mut hover:border-lime hover:text-txt'
                  }`}
                >
                  {watched ? 'Watching' : '☆ Watch'}
                </button>
              </div>
            </div>
          )
        })}
      </div>
      <p className="mt-3 text-[11px] text-dim">
        Data by CoinGecko API · Aged slice via the Analyst proxy (key stays on
        the server); scores are the same quick score as the live feed — open a
        pool for the full 9-factor breakdown.
      </p>
    </section>
  )
}
