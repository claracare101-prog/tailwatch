import type { RiskScore } from '../lib/risk'

const BAND_STYLE: Record<RiskScore['band'], string> = {
  Low: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  Moderate: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  High: 'bg-orange-500/15 text-orange-300 border-orange-500/40',
  Extreme: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
}

export function RiskBadge({ score, band }: { score: number; band: RiskScore['band'] }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-semibold ${BAND_STYLE[band]}`}
      title={`Risk score ${score}/100 — ${band}`}
    >
      <span className="font-mono">{score}</span> {band}
    </span>
  )
}

export function RiskPanel({ risk }: { risk: RiskScore }) {
  const pct = risk.score
  const barColor =
    risk.inconclusive
      ? 'bg-slate-400'
      : risk.band === 'Low'
        ? 'bg-emerald-400'
        : risk.band === 'Moderate'
          ? 'bg-amber-400'
          : risk.band === 'High'
            ? 'bg-orange-400'
            : 'bg-rose-500'
  return (
    <div className="rounded-xl border border-line bg-panel p-4">
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className="text-xs uppercase tracking-wider text-dim">Risk score</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono text-4xl font-bold text-txt">{risk.score}</span>
            <span className="text-sm text-mut">/ 100</span>
            {risk.inconclusive ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-400/40 bg-slate-500/15 px-2 py-0.5 text-xs font-semibold text-slate-300"
                title="LP lock and holder data are both unknown — this token is too new to call"
              >
                Inconclusive — too new to call
              </span>
            ) : (
              <RiskBadge score={risk.score} band={risk.band} />
            )}
          </div>
          <div className="mt-1 text-xs text-mut">
            Score based on {risk.knownFactors}/9 factors
            {risk.unknowns > 0 &&
              ` — ${risk.unknowns} factor${risk.unknowns > 1 ? 's' : ''} unknown, shown as unknown, not counted as bad.`}
            {risk.unknowns === 0 && ' — all factors known.'}
          </div>
        </div>
      </div>
      {(() => {
        const missing = risk.factors.filter(
          (f) => f.status === 'unknown' && (f.id === 'holders' || f.id === 'lp'),
        )
        if (missing.length === 0) return null
        const headroom = missing.reduce((s, f) => s + f.maxPoints, 0)
        return (
          <p className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
            Confidence gate: {missing.map((f) => f.label).join(' + ')} data missing — treat{' '}
            <span className="font-mono font-semibold">{risk.score}</span> as a floor, not a
            verdict. If the missing evidence lands badly this score can rise by up to{' '}
            <span className="font-mono font-semibold">+{headroom}</span> points (to{' '}
            {Math.min(100, risk.score + headroom)}).
          </p>
        )
      })()}
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-line">
        <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
      </div>

      <div className="mt-4 space-y-2">
        {risk.factors.map((f) => (
          <div key={f.id} className="rounded-lg border border-line bg-panel2 px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-txt">{f.label}</span>
              <span
                className={`font-mono text-xs font-semibold ${
                  f.status === 'good'
                    ? 'text-emerald-300'
                    : f.status === 'warn'
                      ? 'text-amber-300'
                      : f.status === 'bad'
                        ? 'text-rose-300'
                        : 'text-dim'
                }`}
              >
                {f.points > 0 ? `+${f.points}` : f.points < 0 ? `${f.points}` : '±0'}
                <span className="text-dim"> / {f.maxPoints}</span>
              </span>
            </div>
            <div className="mt-0.5 flex items-center justify-between gap-2">
              <span className="text-xs text-mut">{f.detail}</span>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                  f.status === 'good'
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : f.status === 'warn'
                      ? 'bg-amber-500/15 text-amber-300'
                      : f.status === 'bad'
                        ? 'bg-rose-500/15 text-rose-300'
                        : 'bg-line text-dim'
                }`}
              >
                {f.value}
              </span>
            </div>
          </div>
        ))}
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-dim">
        Screening aid only — not investment advice. A low score does not mean a token is safe;
        a high score does not prove a rug. Always check the links and the chain yourself.
      </p>
    </div>
  )
}
