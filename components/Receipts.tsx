type ReceiptStats = {
  signals_7d: number;
  avg_pnl_pct: number | null;
  best_pct: number | null;
  best_symbol: string | null;
  hit_rate: number | null;
  median_buyers: number;
};

export function Receipts({ stats }: { stats: ReceiptStats }) {
  return (
    <div className="glass rounded-2xl p-6">
      <div className="mb-4 flex items-baseline justify-between">
        <h2 className="text-lg font-semibold">Performance receipts</h2>
        <span className="text-xs text-muted">last 7 days · live tracked</span>
      </div>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Tile
          label="Signals fired"
          value={stats.signals_7d.toString()}
          accent="text-text"
        />
        <Tile
          label="Avg PnL"
          value={
            stats.avg_pnl_pct != null
              ? `${stats.avg_pnl_pct > 0 ? "+" : ""}${stats.avg_pnl_pct.toFixed(1)}%`
              : "—"
          }
          accent={
            (stats.avg_pnl_pct ?? 0) > 0 ? "text-green" : (stats.avg_pnl_pct ?? 0) < 0 ? "text-red" : "text-muted"
          }
        />
        <Tile
          label="Hit rate"
          value={stats.hit_rate != null ? `${stats.hit_rate}%` : "—"}
          accent={(stats.hit_rate ?? 0) >= 60 ? "text-green" : "text-amber"}
          hint="signals up since fire"
        />
        <Tile
          label="Best call"
          value={
            stats.best_pct != null
              ? `+${stats.best_pct.toFixed(0)}%`
              : "—"
          }
          accent="text-accent2"
          hint={stats.best_symbol ? `$${stats.best_symbol}` : ""}
        />
      </div>
    </div>
  );
}

function Tile({
  label,
  value,
  accent = "text-text",
  hint
}: {
  label: string;
  value: string;
  accent?: string;
  hint?: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-panel2 p-4">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`mt-1 font-mono text-2xl font-bold ${accent}`}>{value}</div>
      {hint && <div className="text-[10px] text-muted">{hint}</div>}
    </div>
  );
}
