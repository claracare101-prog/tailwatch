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

// Decimals needed to show `sigFigs` significant figures for a price.
// $3.26e-11 -> 14 decimals (0.00000000003260); $2.08e-7 -> 10;
// $2.46 -> 3; $72 -> 2. Capped at 15: below ~1e-12 the 4th significant
// figure is noise, and axis labels stay readable.
export function chartPrecision(ref: number, sigFigs = 4): number {
  if (!Number.isFinite(ref) || ref <= 0) return 8
  const decimals = Math.ceil(-Math.log10(ref)) + (sigFigs - 1)
  return Math.max(2, Math.min(15, decimals))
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
