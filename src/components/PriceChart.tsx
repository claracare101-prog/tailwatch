import { useEffect, useRef, useState } from 'react'
import { CandlestickSeries, createChart, type IChartApi, type UTCTimestamp } from 'lightweight-charts'
import { fetchOhlcv, type Timeframe } from '../lib/gecko'
import { chartPrecision } from '../lib/format'

type TfKey = '1m' | '5m' | '1h' | '1d'

const TF_MAP: Record<TfKey, { tf: Timeframe; agg: number; label: string }> = {
  '1m': { tf: 'minute', agg: 1, label: '1m candles' },
  '5m': { tf: 'minute', agg: 5, label: '5m candles' },
  '1h': { tf: 'hour', agg: 1, label: '1h candles' },
  '1d': { tf: 'day', agg: 1, label: '1d candles' },
}

// Real OHLCV from GeckoTerminal only. If the endpoint returns nothing for a
// brand-new pool (no candles yet), the panel says so — it never invents data.
export function PriceChart({ poolAddress }: { poolAddress: string }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const [tf, setTf] = useState<TfKey>('5m')
  const [status, setStatus] = useState<'loading' | 'ok' | 'empty' | 'error'>('loading')
  const [error, setError] = useState('')
  const [hiddenOutliers, setHiddenOutliers] = useState(0)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const chart = createChart(el, {
      width: el.clientWidth,
      height: 260,
      layout: { background: { color: 'transparent' }, textColor: '#93a1b3' },
      grid: { vertLines: { color: '#1c2733' }, horzLines: { color: '#1c2733' } },
      rightPriceScale: { borderColor: '#2b3a4a' },
      timeScale: { borderColor: '#2b3a4a', timeVisible: true, secondsVisible: false },
      crosshair: { vertLine: { color: '#2b3a4a' }, horzLine: { color: '#2b3a4a' } },
    })
    chartRef.current = chart
    const ro = new ResizeObserver(() => {
      if (containerRef.current) chart.applyOptions({ width: containerRef.current.clientWidth })
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      chart.remove()
      chartRef.current = null
    }
  }, [poolAddress])

  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    const { tf: timeframe, agg } = TF_MAP[tf]
    fetchOhlcv(poolAddress, timeframe, agg, 120)
      .then((rows) => {
        if (cancelled || !chartRef.current) return
        if (!rows || rows.length === 0) {
          setStatus('empty')
          return
        }
        const valid = rows.filter((r) => r[1] > 0 && r[4] > 0)
        // Outlier display filter: GeckoTerminal sometimes returns absurd
        // high ticks for minutes-old pools (e.g. a 0.1787 high on a token
        // trading at 2.6e-11), which compresses the real price line to zero.
        // Candles whose high is >100x the median close are hidden from the
        // DISPLAY only — no data is changed, and the count is shown below.
        // Without this, the chart for the freshest tokens (the feed's whole
        // point) is a flat line at zero.
        const closes = [...valid.map((r) => r[4])].sort((a, b) => a - b)
        const medianClose = closes.length > 0 ? closes[Math.floor(closes.length / 2)] : 0
        const filtered =
          medianClose > 0 ? valid.filter((r) => r[2] <= 100 * medianClose) : valid
        const shown = filtered.length > 0 ? filtered : valid
        const hiddenCount = valid.length - shown.length
        // Adaptive precision: the axis/tooltip must resolve the smallest
        // price in the data to 4 significant figures. Fixed 8 decimals
        // rounded sub-1e-8 tokens (common in this feed, e.g. $3.26e-11)
        // to 0.00000000 and flattened their chart to zero.
        const ref = Math.min(
          ...shown.flatMap((r) => [r[1], r[2], r[3], r[4]]).filter((v) => v > 0),
        )
        const precision = chartPrecision(ref)
        const series = chartRef.current.addSeries(CandlestickSeries, {
          upColor: '#22c55e',
          downColor: '#f43f5e',
          borderVisible: false,
          wickUpColor: '#22c55e',
          wickDownColor: '#f43f5e',
          priceFormat: { type: 'price', precision, minMove: 10 ** -precision },
        })
        series.setData(
          shown
            .map((r) => ({
              time: r[0] as UTCTimestamp,
              open: r[1],
              high: r[2],
              low: r[3],
              close: r[4],
            })),
        )
        chartRef.current.timeScale().fitContent()
        setStatus('ok')
        setHiddenOutliers(hiddenCount)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setStatus('error')
        setError(e instanceof Error ? e.message : 'Chart failed to load.')
      })
    return () => {
      cancelled = true
    }
  }, [poolAddress, tf])

  return (
    <div className="rounded-xl border border-line bg-panel p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="text-xs uppercase tracking-wider text-dim">Price chart · USD</span>
        <div className="flex gap-1">
          {(Object.keys(TF_MAP) as TfKey[]).map((k) => (
            <button
              key={k}
              onClick={() => setTf(k)}
              className={`rounded-md px-2 py-1 font-mono text-xs font-semibold ${
                tf === k ? 'bg-lime text-ink' : 'bg-panel2 text-mut hover:text-txt'
              }`}
            >
              {k}
            </button>
          ))}
        </div>
      </div>
      {status === 'loading' && (
        <div className="flex h-[260px] items-center justify-center text-sm text-mut">
          Loading candles from CoinGecko…
        </div>
      )}
      {status === 'empty' && (
        <div className="flex h-[260px] flex-col items-center justify-center gap-1 text-center">
          <p className="text-sm text-txt">No candles yet for this pool.</p>
          <p className="max-w-xs text-xs text-mut">
            This token is minutes old — GeckoTerminal has not published OHLCV for it yet.
            Price-change stats below are live.
          </p>
        </div>
      )}
      {status === 'error' && (
        <div className="flex h-[260px] flex-col items-center justify-center gap-1 text-center">
          <p className="text-sm text-txt">Chart unavailable right now.</p>
          <p className="max-w-xs text-xs text-mut">{error}</p>
        </div>
      )}
      <div ref={containerRef} className={status === 'ok' ? 'block' : 'hidden'} />
      <p className="mt-2 text-[11px] text-dim">
        Candles: CoinGecko onchain OHLCV. Data by CoinGecko API.
        {hiddenOutliers > 0 &&
          ` ${hiddenOutliers} wild candle${hiddenOutliers > 1 ? 's' : ''} hidden from display (high >100× median close) — data unchanged.`}
      </p>
    </div>
  )
}
