import { useEffect, useRef, useState } from 'react'
import {
  CandlestickSeries,
  createChart,
  type AutoscaleInfo,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts'
import { fetchOhlcv, type Timeframe } from '../lib/gecko'
import { chartScale, formatChartPrice } from '../lib/format'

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
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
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
    seriesRef.current = null
    const ro = new ResizeObserver(() => {
      if (containerRef.current) chart.applyOptions({ width: containerRef.current.clientWidth })
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      chart.remove()
      chartRef.current = null
      seriesRef.current = null
    }
  }, [poolAddress])

  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    const { tf: timeframe, agg } = TF_MAP[tf]
    fetchOhlcv(poolAddress, timeframe, agg, 120)
      .then((rows) => {
        if (cancelled || !chartRef.current) return
        // Clean before anything else: every OHLC finite and positive,
        // ascending time, one candle per timestamp (last wins). The
        // library silently mis-renders unsorted/duplicate data, and a
        // zero or NaN low poisons the autoscale for the whole series.
        const byTime = new Map<number, [number, number, number, number, number]>()
        for (const r of rows ?? []) {
          const [t, o, h, l, c] = r
          if (![t, o, h, l, c].every((v) => Number.isFinite(v)) || o <= 0 || h <= 0 || l <= 0 || c <= 0) continue
          byTime.set(t, [t, o, Math.max(h, o, c, l), Math.min(l, o, c, h), c])
        }
        const valid = [...byTime.values()].sort((a, b) => a[0] - b[0])
        if (valid.length === 0) {
          setStatus('empty')
          return
        }
        // Outlier display filter: GeckoTerminal sometimes returns absurd
        // ticks for minutes-old pools (e.g. a 0.1787 high on a token
        // trading at 2.6e-11), which compresses the real price line to
        // zero. Candles whose high is >100x the median close — or whose
        // low is <1/100 of it — are hidden from the DISPLAY only; no data
        // is changed, and the count is shown below. Without this, the
        // chart for the freshest tokens (the feed's whole point) is a
        // flat line at zero.
        const closes = [...valid.map((r) => r[4])].sort((a, b) => a - b)
        const medianClose = closes[Math.floor(closes.length / 2)]
        const filtered = valid.filter(
          (r) => r[2] <= 100 * medianClose && r[3] >= medianClose / 100,
        )
        const shown = filtered.length > 0 ? filtered : valid
        const hiddenCount = valid.length - shown.length
        // Scale, don't precision-bomb: candles are multiplied so the
        // median close sits in [1, 10) and a custom formatter divides
        // back to the real price. The library's built-in formatter at
        // precision >= 11 (what a $2.62e-8 token needs) prints axis
        // labels like 0.6000000000000 .. -0.6000... — correct visible
        // range, every label wrong, line invisible (live, 12 Dec 2026).
        // Scaled values keep tick generation and labels sane from
        // $1e-9 to $100+ alike. See chartScale in lib/format.ts.
        const shownCloses = [...shown.map((r) => r[4])].sort((a, b) => a - b)
        const scale = chartScale(shownCloses[Math.floor(shownCloses.length / 2)])
        const fmt = (scaled: number) => formatChartPrice(scaled / scale)
        // One series at a time: switching timeframe used to stack a new
        // series on top of the old one, and the autoscale then spanned
        // both datasets.
        if (seriesRef.current) {
          chartRef.current.removeSeries(seriesRef.current)
          seriesRef.current = null
        }
        const series = chartRef.current.addSeries(CandlestickSeries, {
          upColor: '#22c55e',
          downColor: '#f43f5e',
          borderVisible: false,
          wickUpColor: '#22c55e',
          wickDownColor: '#f43f5e',
          priceFormat: {
            type: 'custom',
            formatter: fmt,
            tickmarksFormatter: (prices: number[]) => prices.map(fmt),
            minMove: 0.0001,
          },
          // Pad the autoscale so candles never hug the edges, expand a
          // flat/single-candle range to something visible, and never let
          // the axis cross below zero for a positive-price series (the
          // old chart's negative axis labels came from exactly that).
          autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
            const res = original()
            if (!res?.priceRange) return res
            let { minValue: lo, maxValue: hi } = res.priceRange
            if (!(hi > lo) || hi - lo < hi * 0.02) {
              const mid = (lo + hi) / 2 || 1
              lo = mid * 0.98
              hi = mid * 1.02
            } else {
              const pad = (hi - lo) * 0.06
              lo -= pad
              hi += pad
            }
            if (res.priceRange.minValue > 0) lo = Math.max(lo, 0)
            return { priceRange: { minValue: lo, maxValue: hi } }
          },
        })
        seriesRef.current = series
        series.setData(
          shown.map((r) => ({
            time: r[0] as UTCTimestamp,
            open: r[1] * scale,
            high: r[2] * scale,
            low: r[3] * scale,
            close: r[4] * scale,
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
      {/* The chart container stays mounted and visible at full size even
          while loading: creating the chart inside a display:none box
          gives it width 0, and the first paint after data arrives then
          depends on a resize race. Status messages overlay it instead. */}
      <div className="relative h-[260px]">
        <div ref={containerRef} className="absolute inset-0" />
        {status === 'loading' && (
          <div className="absolute inset-0 flex items-center justify-center bg-panel/80 text-sm text-mut">
            Loading candles from CoinGecko…
          </div>
        )}
        {status === 'empty' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-panel/80 text-center">
            <p className="text-sm text-txt">No candles yet for this pool.</p>
            <p className="max-w-xs text-xs text-mut">
              This token is minutes old — GeckoTerminal has not published OHLCV for it yet.
              Price-change stats below are live.
            </p>
          </div>
        )}
        {status === 'error' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-panel/80 text-center">
            <p className="text-sm text-txt">Chart unavailable right now.</p>
            <p className="max-w-xs text-xs text-mut">{error}</p>
          </div>
        )}
      </div>
      <p className="mt-2 text-[11px] text-dim">
        Candles: CoinGecko onchain OHLCV. Data by CoinGecko API.
        {hiddenOutliers > 0 &&
          ` ${hiddenOutliers} wild candle${hiddenOutliers > 1 ? 's' : ''} hidden from display (high >100× or low <1/100× median close) — data unchanged.`}
      </p>
    </div>
  )
}
