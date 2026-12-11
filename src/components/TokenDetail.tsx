import { useEffect, useState } from 'react'
import { baseTokenAddress, dexName, fetchTokenInfo, type IncludedToken, type Pool, type TokenInfoAttrs } from '../lib/gecko'
import { computeRisk } from '../lib/risk'
import { holderOverlay } from '../lib/holderOverlay'
import { fetchMintAuthorities, type MintAuthorities } from '../lib/solana'
import { fmtAge, fmtPct, fmtPrice, fmtUsd, shortAddr } from '../lib/format'
import { fetchTopHolders, type TopHoldersResult } from '../lib/analyst'
import {
  analystEnabled,
  poolSnapshot,
  requestAnalystBrief,
  type AnalystResult,
  type TokenSnapshot,
} from '../lib/aiAnalyst'
import { AnalystResultView } from './AnalystResult'
import { RiskPanel } from './RiskPanel'
import { PriceChart } from './PriceChart'
import type { WatchedToken } from '../lib/store'

interface Props {
  pool: Pool
  token: IncludedToken | null
  watched: WatchedToken | null
  onToggleWatch: (pool: Pool, token: IncludedToken | null, info: TokenInfoAttrs | null) => void
  onSaveAlert: (tokenAddress: string, patch: Partial<WatchedToken>) => void
  onClose: () => void
}

export function TokenDetail({ pool, token, watched, onToggleWatch, onSaveAlert, onClose }: Props) {
  const [info, setInfo] = useState<TokenInfoAttrs | null>(null)
  const [infoState, setInfoState] = useState<'loading' | 'ok' | 'error'>('loading')
  const [infoError, setInfoError] = useState('')
  const [topHolders, setTopHolders] = useState<TopHoldersResult | null>(null)
  const [onChain, setOnChain] = useState<MintAuthorities | null>(null)
  const [aiResult, setAiResult] = useState<AnalystResult | null>(null)
  const [aiSnapshots, setAiSnapshots] = useState<TokenSnapshot[]>([])
  const [aiStatus, setAiStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [aiError, setAiError] = useState('')
  const [priceAbove, setPriceAbove] = useState('')
  const [priceBelow, setPriceBelow] = useState('')
  const [volAbove, setVolAbove] = useState('')
  const [copied, setCopied] = useState(false)

  const a = pool.attributes
  const tokenAddr = baseTokenAddress(pool)
  const name = token?.attributes.name ?? info?.name ?? a.name.split(' / ')[0]
  const symbol = token?.attributes.symbol ?? info?.symbol ?? ''

  useEffect(() => {
    let cancelled = false
    setInfoState('loading')
    fetchTokenInfo(tokenAddr)
      .then((d) => {
        if (cancelled) return
        setInfo(d)
        setInfoState('ok')
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setInfoState('error')
        setInfoError(e instanceof Error ? e.message : 'Token info failed to load.')
      })
    return () => {
      cancelled = true
    }
  }, [tokenAddr])

  // Live top-holders via the Analyst proxy (key server-side). Null when
  // the proxy is not configured or the token has no holder data yet — the
  // keyless distribution row below stays the fallback, never an error.
  useEffect(() => {
    let cancelled = false
    setTopHolders(null)
    fetchTopHolders(tokenAddr).then((d) => {
      if (!cancelled) setTopHolders(d)
    })
    return () => {
      cancelled = true
    }
  }, [tokenAddr])

  // On-chain cross-check: read mint/freeze authority straight from the
  // Solana RPC, independent of the CoinGecko indexer. Read-only, no wallet.
  useEffect(() => {
    let cancelled = false
    setOnChain(null)
    fetchMintAuthorities(tokenAddr).then((r) => {
      if (!cancelled) setOnChain(r)
    })
    return () => {
      cancelled = true
    }
  }, [tokenAddr])

  useEffect(() => {
    if (watched) {
      setPriceAbove(watched.alertPriceAbove != null ? String(watched.alertPriceAbove) : '')
      setPriceBelow(watched.alertPriceBelow != null ? String(watched.alertPriceBelow) : '')
      setVolAbove(watched.alertVolumeH24Above != null ? String(watched.alertVolumeH24Above) : '')
    } else {
      setPriceAbove('')
      setPriceBelow('')
      setVolAbove('')
    }
  }, [watched?.tokenAddress])

  const risk = computeRisk(pool, info)
  const price = Number(a.base_token_price_usd ?? NaN)
  const tx24 = a.transactions.h24

  // Per-token AI brief: the same Analyst endpoint, one token, full 9-factor
  // data attached. Reset whenever a different token is opened.
  useEffect(() => {
    setAiResult(null)
    setAiSnapshots([])
    setAiStatus('idle')
    setAiError('')
  }, [tokenAddr])

  const askAnalyst = async () => {
    setAiStatus('loading')
    setAiError('')
    try {
      const snap = poolSnapshot(pool, token)
      snap.score = risk.score
      snap.band = risk.band
      snap.knownFactors = risk.knownFactors
      snap.inconclusive = risk.inconclusive
      if (info) {
        snap.mint = info.mint_authority ?? undefined
        snap.freeze = info.freeze_authority ?? undefined
        snap.honeypot = info.is_honeypot ?? undefined
        const distTop10 = info.holders?.distribution_percentage?.top_10
        snap.top10Pct = topHolders
          ? topHolders.top10Pct
          : distTop10 != null
            ? Number(distTop10)
            : null
        snap.devPct =
          info.developer_holding_percentage != null
            ? Number(info.developer_holding_percentage)
            : null
        snap.gtScore = info.gt_score
      }
      const r = await requestAnalystBrief([snap])
      setAiSnapshots([snap])
      setAiResult(r)
      setAiStatus('idle')
    } catch (e) {
      setAiStatus('error')
      setAiError(e instanceof Error ? e.message : 'AI Analyst failed.')
    }
  }

  const saveAlerts = () => {
    const toNum = (s: string) => {
      const n = Number(s)
      return s.trim() !== '' && Number.isFinite(n) && n > 0 ? n : null
    }
    onSaveAlert(tokenAddr, {
      alertPriceAbove: toNum(priceAbove),
      alertPriceBelow: toNum(priceBelow),
      alertVolumeH24Above: toNum(volAbove),
    })
  }

  const stat = (label: string, value: string, sub?: string) => (
    <div className="rounded-lg border border-line bg-panel2 px-3 py-2">
      <div className="text-[11px] uppercase tracking-wider text-dim">{label}</div>
      <div className="mt-0.5 font-mono text-sm font-semibold text-txt">{value}</div>
      {sub && <div className="text-[11px] text-mut">{sub}</div>}
    </div>
  )

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          {token?.attributes.image_url || info?.image_url ? (
            <img
              src={token?.attributes.image_url ?? info?.image_url ?? ''}
              alt=""
              className="h-11 w-11 rounded-full border border-line bg-panel2 object-cover"
              onError={(e) => {
                ;(e.target as HTMLImageElement).style.display = 'none'
              }}
            />
          ) : (
            <div className="flex h-11 w-11 items-center justify-center rounded-full border border-line bg-panel2 font-mono text-lg font-bold text-lime">
              {(symbol || name || '?').slice(0, 1).toUpperCase()}
            </div>
          )}
          <div>
            <h2 className="text-lg font-bold leading-tight text-txt">
              {name} <span className="text-mut">· {symbol}</span>
            </h2>
            <p className="font-mono text-xs text-dim">
              {shortAddr(tokenAddr)} · {dexName(pool)} · pool {fmtAge(a.pool_created_at)}
            </p>
          </div>
        </div>
        <button
          onClick={onClose}
          className="rounded-lg border border-line bg-panel2 px-2.5 py-1 text-sm text-mut hover:text-txt"
          aria-label="Close detail"
        >
          ✕
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {stat('Price', fmtPrice(a.base_token_price_usd))}
        {stat('Liquidity', fmtUsd(a.reserve_in_usd))}
        {stat('Volume 24h', fmtUsd(a.volume_usd.h24), `${tx24.buys} buys · ${tx24.sells} sells`)}
        {stat('FDV', fmtUsd(a.fdv_usd))}
        {stat('Market cap', fmtUsd(a.market_cap_usd))}
        {stat(
          'Change 5m / 1h / 24h',
          `${fmtPct(a.price_change_percentage.m5)} / ${fmtPct(a.price_change_percentage.h1)} / ${fmtPct(a.price_change_percentage.h24)}`,
        )}
      </div>

      <PriceChart poolAddress={a.address} />

      {infoState === 'loading' && (
        <div className="rounded-xl border border-line bg-panel p-4 text-sm text-mut">
          Loading token safety data from CoinGecko…
        </div>
      )}
      {infoState === 'error' && (
        <div className="rounded-xl border border-line bg-panel p-4 text-sm">
          <p className="text-txt">Risk factors unavailable right now.</p>
          <p className="mt-1 text-xs text-mut">
            {infoError} The price, liquidity and volume above are still live. Risk is computed from
            the pool data alone below — mint/freeze, honeypot and holder fields are unknown, not
            assumed safe.
          </p>
        </div>
      )}
      <RiskPanel risk={risk} />

      <div className="rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs uppercase tracking-wider text-dim">AI Analyst · this token</div>
          {analystEnabled() && (
            <button
              onClick={askAnalyst}
              disabled={aiStatus === 'loading'}
              className="rounded-lg bg-lime px-3 py-1.5 text-sm font-bold text-ink hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {aiStatus === 'loading'
                ? 'Reading the data… (~10s)'
                : aiResult
                  ? 'Ask again with fresh data'
                  : '✦ Ask the AI Analyst'}
            </button>
          )}
        </div>
        {!analystEnabled() && (
          <p className="mt-2 text-sm text-mut">
            AI Analyst is not configured in this build — the proxy URL was not set at build time.
          </p>
        )}
        {aiStatus === 'idle' && !aiResult && analystEnabled() && (
          <p className="mt-2 text-sm text-mut">
            The model reads this token&apos;s live price, liquidity, volume and full 9-factor risk
            score, then writes a short read on it — what stands out, and what to watch. Every
            claim it makes is checked against the numbers above before it is shown.
          </p>
        )}
        {aiStatus === 'error' && (
          <p className="mt-2 text-sm">
            <strong className="text-rose-300">AI Analyst failed:</strong>{' '}
            <span className="text-txt">{aiError}</span> — no brief was faked in its place.
          </p>
        )}
        {aiResult && (
          <div className="mt-3">
            <AnalystResultView result={aiResult} snapshots={aiSnapshots} />
          </div>
        )}
      </div>

      {topHolders && (
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="text-xs uppercase tracking-wider text-dim">Top holders · live (Analyst)</div>
          <p className="mt-1 text-sm text-txt">
            Top 10 hold{' '}
            <span className="font-mono font-semibold">{topHolders.top10Pct.toFixed(1)}%</span> of
            supply.
          </p>
          <div className="mt-2 space-y-1">
            {topHolders.holders.slice(0, 5).map((h) => (
              <div key={h.address} className="flex items-center justify-between gap-2 text-sm">
                <span className="font-mono text-mut">
                  #{h.rank} {shortAddr(h.address)}
                  {h.label ? ` · ${h.label}` : ''}
                </span>
                <span className="font-mono font-semibold text-txt">{h.percentage.toFixed(2)}%</span>
              </div>
            ))}
          </div>
          {(() => {
            const ov = holderOverlay(risk, topHolders.top10Pct)
            if (!ov) return null
            return (
              <p className="mt-2 rounded-lg border border-line bg-panel2 px-3 py-2 text-sm text-txt">
                Holder evidence in the score:{' '}
                <span className="font-mono font-semibold">
                  {ov.top10Pct.toFixed(1)}% → +{ov.points} pts
                </span>{' '}
                ({ov.label}).{' '}
                {ov.fillsUnknown ? (
                  <>
                    The published distribution is not out yet, so the base score{' '}
                    <span className="font-mono font-semibold">{ov.baseScore}</span> counted this
                    factor as unknown; with live holder data included the score is{' '}
                    <span className="font-mono font-semibold">
                      {ov.adjustedScore} ({ov.adjustedBand})
                    </span>
                    .
                  </>
                ) : (
                  <>
                    Score with holder concentration included:{' '}
                    <span className="font-mono font-semibold">
                      {ov.adjustedScore} ({ov.adjustedBand})
                    </span>
                    .
                  </>
                )}
              </p>
            )
          })()}
          <p className="mt-2 text-[11px] leading-relaxed text-dim">
            Live top-holders via the CoinGecko Analyst plan through the Tailwatch proxy — the API
            key stays server-side and never reaches your browser. Minutes-old tokens usually have
            no holder data yet; then this panel stays hidden and the distribution row below
            applies.
          </p>
        </div>
      )}

      <div className="rounded-xl border border-line bg-panel p-4">
        <div className="text-xs uppercase tracking-wider text-dim">On-chain check · Solana RPC</div>
        {onChain === null && (
          <p className="mt-2 text-sm text-mut">Checking the mint account on-chain…</p>
        )}
        {onChain !== null && onChain.status === 'unavailable' && (
          <p className="mt-2 text-sm text-txt">
            <span className="rounded bg-line px-1.5 py-0.5 text-[11px] font-semibold text-dim">
              RPC unavailable
            </span>{' '}
            <span className="text-mut">
              Could not reach a Solana RPC ({onChain.error}) — authority values below come from
              CoinGecko only, not verified on-chain.
            </span>
          </p>
        )}
        {onChain !== null && onChain.status === 'ok' && (
          <div className="mt-2 space-y-1.5 text-sm">
            {(() => {
              const gtMint = info?.mint_authority ?? null
              const gtFreeze = info?.freeze_authority ?? null
              const mintMatch =
                gtMint === null || gtMint === 'unknown'
                  ? null
                  : (gtMint === 'no') === onChain.mintRevoked
              const freezeMatch =
                gtFreeze === null || gtFreeze === 'unknown'
                  ? null
                  : (gtFreeze === 'no') === onChain.freezeRevoked
              const compared = [mintMatch, freezeMatch].filter((m) => m !== null)
              const mismatch = compared.some((m) => m === false)
              return (
                <>
                  <p>
                    {mismatch ? (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-300">
                        On-chain differs from CoinGecko
                      </span>
                    ) : (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                        Verified on-chain ✓
                      </span>
                    )}{' '}
                    <span className="text-mut">
                      {mismatch
                        ? 'The chain disagrees with the indexer on at least one authority — both values are shown below, chain first.'
                        : compared.length > 0
                          ? 'Mint/freeze authority read straight from the mint account matches CoinGecko.'
                          : 'Mint/freeze authority read straight from the mint account (CoinGecko has no data to compare).'}
                    </span>
                  </p>
                  <div className="flex justify-between gap-2">
                    <span className="text-mut">Mint authority (chain)</span>
                    <span className="font-mono text-txt">
                      {onChain.mintRevoked ? 'Revoked' : 'Still active'}
                      {mintMatch === false && (
                        <span className="text-amber-300">
                          {' '}
                          · CoinGecko says {gtMint === 'no' ? 'Revoked' : 'Still active'}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-mut">Freeze authority (chain)</span>
                    <span className="font-mono text-txt">
                      {onChain.freezeRevoked ? 'Revoked' : 'Still active'}
                      {freezeMatch === false && (
                        <span className="text-amber-300">
                          {' '}
                          · CoinGecko says {gtFreeze === 'no' ? 'Revoked' : 'Still active'}
                        </span>
                      )}
                    </span>
                  </div>
                  <p className="text-[11px] text-dim">
                    Read-only getAccountInfo via {onChain.rpc.replace('https://', '')} — no wallet,
                    no signing.
                  </p>
                </>
              )
            })()}
          </div>
        )}
      </div>

      {info && (
        <div className="rounded-xl border border-line bg-panel p-4">
          <div className="text-xs uppercase tracking-wider text-dim">Token info</div>
          <dl className="mt-2 space-y-1.5 text-sm">
            <div className="flex justify-between gap-2">
              <dt className="text-mut">Holders</dt>
              <dd className="font-mono text-txt">
                {info.holders.count != null ? info.holders.count.toLocaleString() : 'unknown'}
              </dd>
            </div>
            {info.holders.distribution_percentage && (
              <div className="flex justify-between gap-2">
                <dt className="text-mut">Top 10 / 11–20 / 21–40 / rest</dt>
                <dd className="font-mono text-txt">
                  {info.holders.distribution_percentage.top_10 ?? '—'}% /{' '}
                  {info.holders.distribution_percentage['11_20'] ?? '—'}% /{' '}
                  {info.holders.distribution_percentage['21_40'] ?? '—'}% /{' '}
                  {info.holders.distribution_percentage.rest ?? '—'}%
                </dd>
              </div>
            )}
            <div className="flex justify-between gap-2">
              <dt className="text-mut">Dev wallet</dt>
              <dd className="font-mono text-txt">
                {info.developer_address ? shortAddr(info.developer_address) : 'unknown'}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-mut">Launchpad graduation</dt>
              <dd className="font-mono text-txt">
                {info.launchpad_details
                  ? info.launchpad_details.completed
                    ? `Graduated${info.launchpad_details.completed_at ? ` ${new Date(info.launchpad_details.completed_at).toLocaleDateString()}` : ''}`
                    : (info.launchpad_details.graduation_percentage ?? 0) >= 1
                      ? 'Past 100% — migration pending'
                      : `${((info.launchpad_details.graduation_percentage ?? 0) * 100).toFixed(1)}% to graduation`
                  : '—'}
              </dd>
            </div>
            {info.description && (
              <div className="pt-1">
                <dt className="text-mut">Description</dt>
                <dd className="mt-0.5 text-txt">{info.description}</dd>
              </div>
            )}
            {(info.twitter_handle || info.telegram_handle) && (
              <div className="flex gap-4 pt-1 text-xs">
                {info.twitter_handle && (
                  <a
                    className="text-lime hover:underline"
                    href={`https://x.com/${info.twitter_handle}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    @{info.twitter_handle} on X
                  </a>
                )}
                {info.telegram_handle && (
                  <a
                    className="text-lime hover:underline"
                    href={`https://t.me/${info.telegram_handle}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Telegram
                  </a>
                )}
              </div>
            )}
          </dl>
        </div>
      )}

      <div className="rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs uppercase tracking-wider text-dim">Watchlist &amp; alerts</div>
          <button
            onClick={() => onToggleWatch(pool, token, info)}
            className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
              watched ? 'bg-rose-500/15 text-rose-300 border border-rose-500/40' : 'bg-lime text-ink'
            }`}
          >
            {watched ? '★ Watching — remove' : '☆ Add to watchlist'}
          </button>
        </div>
        {watched ? (
          <div className="mt-3 space-y-2">
            <p className="text-xs text-mut">
              Alerts poll every 30s while this tab is open. No push, no server — in-tab only.
              {Number.isFinite(price) && ` Current price ${fmtPrice(price)}.`}
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <label className="block text-xs text-mut">
                Alert if price rises above ($)
                <input
                  value={priceAbove}
                  onChange={(e) => setPriceAbove(e.target.value)}
                  inputMode="decimal"
                  placeholder="e.g. 0.01"
                  className="mt-1 w-full rounded-lg border border-line bg-panel2 px-2 py-1.5 font-mono text-sm text-txt outline-none focus:border-lime"
                />
              </label>
              <label className="block text-xs text-mut">
                Alert if price falls below ($)
                <input
                  value={priceBelow}
                  onChange={(e) => setPriceBelow(e.target.value)}
                  inputMode="decimal"
                  placeholder="e.g. 0.0001"
                  className="mt-1 w-full rounded-lg border border-line bg-panel2 px-2 py-1.5 font-mono text-sm text-txt outline-none focus:border-lime"
                />
              </label>
              <label className="block text-xs text-mut">
                Alert if 24h volume above ($)
                <input
                  value={volAbove}
                  onChange={(e) => setVolAbove(e.target.value)}
                  inputMode="decimal"
                  placeholder="e.g. 100000"
                  className="mt-1 w-full rounded-lg border border-line bg-panel2 px-2 py-1.5 font-mono text-sm text-txt outline-none focus:border-lime"
                />
              </label>
            </div>
            <button
              onClick={saveAlerts}
              className="rounded-lg border border-line bg-panel2 px-3 py-1.5 text-sm font-semibold text-txt hover:border-lime"
            >
              Save alert thresholds
            </button>
          </div>
        ) : (
          <p className="mt-2 text-xs text-mut">
            Add to your watchlist to set price and volume alerts for this token.
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-2 text-sm">
        <button
          onClick={() => {
            const done = () => {
              setCopied(true)
              setTimeout(() => setCopied(false), 2000)
            }
            if (navigator.clipboard?.writeText) {
              navigator.clipboard.writeText(tokenAddr).then(done, () => setCopied(false))
            }
          }}
          className="rounded-lg border border-line bg-panel2 px-3 py-1.5 font-semibold text-txt hover:border-lime"
          title={tokenAddr}
        >
          {copied ? '✓ Mint address copied' : '⧉ Copy mint address'}
        </button>
        <a
          className="rounded-lg border border-line bg-panel2 px-3 py-1.5 font-semibold text-txt hover:border-lime"
          href={`https://www.geckoterminal.com/solana/pools/${a.address}`}
          target="_blank"
          rel="noreferrer"
        >
          GeckoTerminal ↗
        </a>
        <a
          className="rounded-lg border border-line bg-panel2 px-3 py-1.5 font-semibold text-txt hover:border-lime"
          href={`https://solscan.io/token/${tokenAddr}`}
          target="_blank"
          rel="noreferrer"
        >
          Solscan ↗
        </a>
        <a
          className="rounded-lg border border-line bg-panel2 px-3 py-1.5 font-semibold text-txt hover:border-lime"
          href={`https://solscan.io/account/${tokenAddr}`}
          target="_blank"
          rel="noreferrer"
        >
          Mint account ↗
        </a>
      </div>
      <p className="text-[11px] text-dim">Data by CoinGecko API · Prices and risk data refresh with the live feed.</p>
    </div>
  )
}
