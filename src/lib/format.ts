// Small formatting helpers — no dependencies.

export function fmtUsd(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—'
  const n = typeof v === 'string' ? Number(v) : v
  if (!Number.isFinite(n)) return '—'
  if (n === 0) return '$0'
  if (n < 0.000001) return `$${n.toExponential(1)}`
  if (n < 0.01) return `$${n.toFixed(6)}`
  if (n < 1) return `$${n.toFixed(4)}`
  if (n < 1000) return `$${n.toFixed(2)}`
  if (n < 1_000_000) return `$${(n / 1000).toFixed(1)}K`
  if (n < 1_000_000_000) return `$${(n / 1_000_000).toFixed(2)}M`
  return `$${(n / 1_000_000_000).toFixed(2)}B`
}

export function fmtPrice(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—'
  const n = typeof v === 'string' ? Number(v) : v
  if (!Number.isFinite(n) || n === 0) return '—'
  if (n < 0.000001) return `$${n.toExponential(2)}`
  if (n < 0.01) return `$${n.toPrecision(3)}`
  if (n < 1) return `$${n.toFixed(4)}`
  return `$${n.toFixed(4)}`
}

// --- Chart axis scaling -------------------------------------------------
// lightweight-charts' built-in price formatter breaks at the precisions
// sub-1e-6 tokens need: with precision 11 / minMove 1e-11 the axis for a
// $2.62e-8 token rendered labels like 0.6000000000000 .. -0.6000... while
// the candles sat invisible in the middle (live capture, 12 Dec 2026; the
// same failure reproduces in isolation — visible range correct, every
// tick label wrong). The fix is to never hand the library tiny numbers:
// candles are multiplied by chartScale() so the median close lands in
// [1, 10), and a custom formatter divides back and prints the real price
// (exponential below $0.0001, e.g. 2.62e-8). Axis, crosshair and last-price
// label all go through that formatter, at every price magnitude.
export function chartScale(median: number): number {
  if (!Number.isFinite(median) || median <= 0) return 1
  return 10 ** -Math.floor(Math.log10(median))
}

export function formatChartPrice(original: number): string {
  if (!Number.isFinite(original)) return ''
  if (original === 0) return '0'
  const a = Math.abs(original)
  if (a < 0.0001) return original.toExponential(2)
  if (a < 1) return original.toPrecision(4)
  if (a < 1000) return original.toFixed(2)
  return original.toLocaleString(undefined, { maximumFractionDigits: 2 })
}

export function fmtPct(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—'
  const n = typeof v === 'string' ? Number(v) : v
  if (!Number.isFinite(n)) return '—'
  return `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`
}

export function fmtAge(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime()
  if (!Number.isFinite(ms) || ms < 0) return 'just now'
  const m = Math.floor(ms / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m ago`
  const d = Math.floor(h / 24)
  return `${d}d ${h % 24}h ago`
}

export function shortAddr(addr: string): string {
  return addr.length > 12 ? `${addr.slice(0, 4)}…${addr.slice(-4)}` : addr
}
