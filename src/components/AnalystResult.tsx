// Shared renderer for an AI Analyst result — used by the Analyst tab
// (cohort brief) and by the per-token brief in TokenDetail. Every flag
// shows whether its cited evidence matched the data the LLM was given
// (verified by the caller); a flag that could not be verified is labelled
// as such instead of being shown as a fact.

import {
  EVIDENCE_LABELS,
  formatEvidenceValue,
  verifyFlag,
  type AnalystResult,
  type TokenSnapshot,
} from '../lib/aiAnalyst'

const SEVERITY_STYLE: Record<string, string> = {
  high: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
  medium: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  low: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
}

export function AnalystResultView({
  result,
  snapshots,
  onOpenToken,
}: {
  result: AnalystResult
  snapshots: TokenSnapshot[]
  onOpenToken?: (tokenAddress: string) => void
}) {
  const byAddr = new Map(snapshots.map((s) => [s.address, s]))
  return (
    <div className="space-y-4">
      <div>
        <div className="text-xs uppercase tracking-wider text-dim">
          AI research brief · {result.tokensAnalyzed} token{result.tokensAnalyzed === 1 ? '' : 's'} analysed ·{' '}
          {new Date(result.generatedAt).toLocaleTimeString()}
        </div>
        {result.brief.split(/\n\n+/).map((para, i) => (
          <p key={i} className="mt-2 text-sm leading-relaxed text-txt">
            {para}
          </p>
        ))}
      </div>

      {result.flags.length === 0 ? (
        <p className="rounded-lg border border-line bg-panel2 px-3 py-2 text-sm text-mut">
          No anomalies flagged in this cohort — the analyst found nothing in the data that stood
          out as anomalous.
        </p>
      ) : (
        <div className="space-y-2">
          <div className="text-xs uppercase tracking-wider text-dim">
            Anomaly flags ({result.flags.length})
          </div>
          {result.flags.map((f) => {
            const snap = byAddr.get(f.tokenAddress)
            const verified = snap ? verifyFlag(f, snap) : false
            return (
              <div key={`${f.tokenAddress}-${f.title}`} className="rounded-lg border border-line bg-panel2 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold uppercase ${SEVERITY_STYLE[f.severity] ?? ''}`}
                  >
                    {f.severity}
                  </span>
                  <span className="text-sm font-bold text-txt">{f.title}</span>
                  <span className="font-mono text-xs text-mut">{f.symbol}</span>
                  <span className="ml-auto text-[11px]">
                    {verified ? (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-300">
                        ✓ cited values match the data sent
                      </span>
                    ) : (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-300">
                        ⚠ could not verify — data moved on
                      </span>
                    )}
                  </span>
                </div>
                <p className="mt-1.5 text-sm text-mut">{f.claim}</p>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                  {Object.entries(f.evidence).map(([k, v]) => (
                    <span key={k} className="font-mono text-[11px] text-dim">
                      {EVIDENCE_LABELS[k] ?? k}:{' '}
                      <span className="text-txt">{formatEvidenceValue(k, v)}</span>
                    </span>
                  ))}
                </div>
                {onOpenToken && (
                  <button
                    onClick={() => onOpenToken(f.tokenAddress)}
                    className="mt-2 rounded-lg border border-line bg-panel px-2.5 py-1 text-xs font-semibold text-txt hover:border-lime"
                  >
                    Open {f.symbol} in the feed — check the numbers yourself ↗
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

      <p className="rounded-lg border border-line bg-panel2 px-3 py-2 text-xs leading-relaxed text-mut">
        <strong className="text-txt">What this does not prove: </strong>
        {result.caveats}
      </p>
      <p className="text-[11px] text-dim">
        Written by {result.model} (Runcrate free tier) from the live numbers above — the model
        key stays server-side in the Tailwatch proxy and never reaches your browser. The check
        verifies the cited VALUES against the data the model was given — it does not verify
        the model's reasoning in the brief text. A flag is a reason to look closer, not a
        verdict — and a token with no flag is not safe.
      </p>
    </div>
  )
}
