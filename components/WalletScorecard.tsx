"use client";

type SignalRecord = {
  id: number;
  token_symbol: string | null;
  score: number;
  pnl_pct: number | null;
  peak_pct?: number | null;
  pnl_24h_pct: number | null;
  detected_at: string;
};

export function WalletScorecard({ signals, address }: { signals: SignalRecord[]; address: string }) {
  if (!signals.length) {
    return (
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-1 text-lg font-semibold">📊 Signal track record</h2>
        <p className="text-sm text-muted">
          This wallet hasn&apos;t triggered any signals yet. They will appear here when 2+ smart wallets (including this one)
          buy the same token.
        </p>
      </div>
    );
  }

  // Use peak_pct as primary metric — best achievable return per signal
  const peakOf = (s: SignalRecord) => s.peak_pct ?? s.pnl_pct;
  const tracked = signals.filter((s) => peakOf(s) != null);
  const wins = tracked.filter((s) => (peakOf(s) || 0) > 0).length;
  const hitRate = tracked.length ? Math.round((wins / tracked.length) * 100) : null;
  const avgPeak = tracked.length
    ? tracked.reduce((acc, s) => acc + (peakOf(s) || 0), 0) / tracked.length
    : null;
  const best = tracked.length
    ? tracked.reduce((b, s) => ((peakOf(s) || 0) > (peakOf(b) || 0) ? s : b))
    : null;

  return (
    <div className="glass rounded-2xl p-6">
      <div className="mb-4 flex items-baseline justify-between">
        <h2 className="text-lg font-semibold">📊 Signal track record</h2>
        <span className="text-xs text-muted">{signals.length} signals fired with this wallet</span>
      </div>

      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="rounded-lg border border-border bg-panel2 p-3">
          <div className="text-[10px] uppercase tracking-wider text-muted">Avg peak return</div>
          <div className={`mt-1 font-mono text-2xl font-bold ${avgPeak == null ? "text-muted" : avgPeak > 0 ? "text-green" : "text-red"}`}>
            {avgPeak != null ? `${avgPeak > 0 ? "+" : ""}${avgPeak.toFixed(1)}%` : "—"}
          </div>
        </div>
        <div className="rounded-lg border border-border bg-panel2 p-3">
          <div className="text-[10px] uppercase tracking-wider text-muted">Peak hit rate</div>
          <div className={`mt-1 font-mono text-2xl font-bold ${hitRate == null ? "text-muted" : hitRate >= 50 ? "text-green" : "text-amber"}`}>
            {hitRate != null ? `${hitRate}%` : "—"}
          </div>
        </div>
        <div className="rounded-lg border border-border bg-panel2 p-3">
          <div className="text-[10px] uppercase tracking-wider text-muted">Best call (peak)</div>
          <div className="mt-1 font-mono text-xl font-bold text-green">
            {best && peakOf(best) != null ? `+${(peakOf(best) || 0).toFixed(0)}%` : "—"}
          </div>
          {best && (
            <div className="text-[10px] text-muted">${best.token_symbol || "?"}</div>
          )}
        </div>
        <div className="rounded-lg border border-border bg-panel2 p-3">
          <div className="text-[10px] uppercase tracking-wider text-muted">Tracked / total</div>
          <div className="mt-1 font-mono text-2xl font-bold">{tracked.length}/{signals.length}</div>
        </div>
      </div>

      {/* Recent signals */}
      <ul className="space-y-1.5 text-sm">
        {signals.slice(0, 8).map((s) => {
          const peak = peakOf(s);
          return (
            <li key={s.id} className="flex items-center justify-between border-b border-border/40 pb-1.5">
              <a href={`/signal/${s.id}`} className="hover:text-accent">
                <span className="rounded bg-panel2 px-1.5 py-0.5 font-mono text-[10px]">{Math.round(s.score)}</span>
                <span className="ml-2 font-medium">${s.token_symbol || "?"}</span>
              </a>
              <div className="flex items-center gap-2">
                {s.peak_pct != null && s.peak_pct > 5 && (
                  <span className="rounded-md border border-green/30 bg-green/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-green">
                    🏔 +{s.peak_pct.toFixed(0)}%
                  </span>
                )}
                <span
                  className={`font-mono text-xs font-semibold ${
                    peak == null ? "text-muted" : peak > 0 ? "text-green" : "text-red"
                  }`}
                >
                  {peak != null ? `${peak > 0 ? "+" : ""}${peak.toFixed(1)}%` : "tracking…"}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
