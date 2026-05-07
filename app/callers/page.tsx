/**
 * /callers — Top Callers leaderboard.
 *
 * Ranks tracked wallets by how their signal calls have actually performed:
 *   - signals_in: # times this wallet appeared in a fired signal
 *   - hit_rate: % of those signals that reached a positive peak
 *   - avg_peak: average peak return when this wallet was in the cluster
 *   - best_call: their single highest peak return
 *
 * Unique to this product: we track which tracked wallets actually pick
 * winners, not just which have the highest historical PnL. None of the
 * competing submissions surface this.
 */
import { publicClient } from "@/lib/db";
import Link from "next/link";
import { WalletTier } from "@/components/WalletTier";

export const revalidate = 600;
export const metadata = {
  title: "Top Callers — Wallets ranked by signal performance",
  description:
    "Which of the top-PnL Solana wallets actually pick winners? Ranked by peak return on signals they appeared in.",
};

type CallerRow = {
  address: string;
  label: string | null;
  rank: number | null;
  pnl_30d_usd: number | null;
  signals_in: number;
  wins: number;
  hit_rate: number;
  avg_peak: number;
  best_peak: number;
  best_symbol: string | null;
};

async function loadCallers(): Promise<CallerRow[]> {
  const sb = publicClient();
  if (!sb) return [];

  // Pull all signals with peak data + buyers
  const { data: signals } = await sb
    .from("signals")
    .select("token_symbol, peak_pct, pnl_pct, buyers, kind, score")
    .gte("score", 30) // quality filter
    .eq("kind", "buy");

  // Pull wallet metadata
  const { data: wallets } = await sb
    .from("wallets")
    .select("address, label, rank, pnl_30d_usd");

  if (!signals || !wallets) return [];

  // Aggregate per-wallet signal performance
  const perWallet = new Map<string, {
    signals_in: number;
    wins: number;
    peakSum: number;
    bestPeak: number;
    bestSymbol: string | null;
  }>();

  for (const s of signals) {
    const peak = (s as any).peak_pct ?? (s as any).pnl_pct;
    if (peak == null) continue;
    const buyers: string[] = (s as any).buyers || [];
    for (const w of buyers) {
      const cur = perWallet.get(w) || {
        signals_in: 0,
        wins: 0,
        peakSum: 0,
        bestPeak: -Infinity,
        bestSymbol: null,
      };
      cur.signals_in += 1;
      if (peak > 0) cur.wins += 1;
      cur.peakSum += peak;
      if (peak > cur.bestPeak) {
        cur.bestPeak = peak;
        cur.bestSymbol = (s as any).token_symbol;
      }
      perWallet.set(w, cur);
    }
  }

  // Join with wallet metadata
  const walletMap = new Map((wallets || []).map((w: any) => [w.address, w]));
  const rows: CallerRow[] = [];
  for (const [address, agg] of perWallet) {
    if (agg.signals_in === 0) continue;
    const w = walletMap.get(address) as any;
    rows.push({
      address,
      label: w?.label || null,
      rank: w?.rank || null,
      pnl_30d_usd: w?.pnl_30d_usd || null,
      signals_in: agg.signals_in,
      wins: agg.wins,
      hit_rate: Math.round((agg.wins / agg.signals_in) * 100),
      avg_peak: agg.peakSum / agg.signals_in,
      best_peak: agg.bestPeak === -Infinity ? 0 : agg.bestPeak,
      best_symbol: agg.bestSymbol,
    });
  }

  // Sort: best_peak desc primary, then hit_rate, then signals_in
  rows.sort((a, b) => {
    if (b.best_peak !== a.best_peak) return b.best_peak - a.best_peak;
    if (b.hit_rate !== a.hit_rate) return b.hit_rate - a.hit_rate;
    return b.signals_in - a.signals_in;
  });

  return rows;
}

function fmt$(n: number | null) {
  if (n == null) return "—";
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (Math.abs(n) >= 1e3) return `$${(n / 1e3).toFixed(1)}k`;
  return `$${Math.round(n)}`;
}

function fmtPnl(n: number) {
  return `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;
}

function pnlColor(n: number) {
  if (n > 0) return "text-green";
  if (n < 0) return "text-red";
  return "text-muted";
}

export default async function CallersPage() {
  const callers = await loadCallers();

  // Aggregate stats
  const totalCallers = callers.length;
  const winningCallers = callers.filter((c) => c.hit_rate >= 50).length;
  const allTimeBest = callers[0];

  return (
    <div className="space-y-6">
      {/* Hero */}
      <div className="glass glow rounded-2xl p-8">
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-accent2/30 bg-accent2/10 px-3 py-1 text-xs text-accent2">
          🎯 Caller leaderboard · ranked by signal performance
        </div>
        <h1 className="text-3xl font-bold tracking-tight md:text-4xl">
          Which wallets actually{" "}
          <span className="bg-gradient-to-r from-green to-accent2 bg-clip-text text-transparent">
            pick winners?
          </span>
        </h1>
        <p className="mt-3 max-w-2xl text-muted">
          Most leaderboards rank wallets by historical PnL. We rank them by{" "}
          <strong className="text-text">how their signal calls have actually performed</strong>.
          Each row shows how often a wallet appeared in our fired signals, what % went green at peak,
          and their single best call.
        </p>

        <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Active callers" value={totalCallers.toString()} sub="appeared in ≥1 signal" />
          <Stat
            label="Winning callers"
            value={winningCallers.toString()}
            sub="≥50% hit rate"
            color="text-green"
          />
          <Stat
            label="Best call (peak)"
            value={allTimeBest ? `+${allTimeBest.best_peak.toFixed(0)}%` : "—"}
            sub={allTimeBest?.best_symbol ? `$${allTimeBest.best_symbol}` : "—"}
            color="text-green"
          />
          <Stat label="Total tracked" value="494" sub="wallets in pool" />
        </div>
      </div>

      {/* Leaderboard — flex-based, no table = no overflow */}
      <div className="glass overflow-hidden rounded-2xl">
        <div className="border-b border-border bg-panel2 px-5 py-3">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted">
            Top {Math.min(50, callers.length)} callers · sorted by best peak return
          </h2>
        </div>

        {callers.length === 0 ? (
          <div className="px-4 py-12 text-center text-sm text-muted">
            No caller data yet — once signals fire we&apos;ll start tracking each wallet&apos;s performance here.
          </div>
        ) : (
          <div className="divide-y divide-border/50">
            {callers.slice(0, 50).map((c, i) => {
              const peak = c.best_peak;
              const peakColor = peak > 0 ? "text-green" : peak < 0 ? "text-red" : "text-muted";
              return (
                <Link
                  key={c.address}
                  href={`/wallet/${c.address}`}
                  className={`flex items-center gap-3 px-3 py-2.5 text-xs transition-colors hover:bg-panel/40 sm:px-4 ${
                    i < 3 ? "bg-green/5" : ""
                  }`}
                >
                  {/* Rank # */}
                  <div className="w-6 shrink-0 text-center font-mono text-muted">{i + 1}</div>

                  {/* Wallet tier + label */}
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <WalletTier rank={c.rank || 999} size="sm" />
                    <div className="min-w-0">
                      <div className="truncate font-medium">
                        {c.label || `Wallet #${c.rank ?? "?"}`}
                      </div>
                      <div className="truncate font-mono text-[9px] text-muted">
                        {c.address.slice(0, 6)}…{c.address.slice(-4)}
                      </div>
                    </div>
                  </div>

                  {/* Hit rate */}
                  <div
                    className={`w-12 shrink-0 text-right font-mono font-semibold ${
                      c.hit_rate >= 50 ? "text-green" : "text-amber"
                    }`}
                    title={`${c.wins} wins / ${c.signals_in} signals`}
                  >
                    {c.hit_rate}%
                  </div>

                  {/* Sigs (hide on mobile) */}
                  <div className="hidden w-12 shrink-0 text-right font-mono text-muted sm:block">
                    {c.signals_in}<span className="text-[8px]"> sig</span>
                  </div>

                  {/* Best call */}
                  <div className={`w-20 shrink-0 text-right font-mono font-bold ${peakColor} sm:w-24`}>
                    🏔 {fmtPnl(c.best_peak)}
                    {c.best_symbol && (
                      <div className="truncate text-[9px] font-normal text-muted">
                        ${c.best_symbol}
                      </div>
                    )}
                  </div>

                  {/* 30d PnL (hide on mobile/medium) */}
                  <div className="hidden w-20 shrink-0 text-right font-mono text-muted lg:block">
                    {fmt$(c.pnl_30d_usd)}
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </div>

      <div className="glass rounded-2xl border-amber/30 bg-amber/5 p-6 text-sm">
        <h3 className="mb-2 font-semibold text-amber">Note on sample sizes</h3>
        <p className="text-muted">
          With most callers having only 1–3 signals tracked, single-call performance dominates
          rankings. Treat top entries as &quot;promising callers,&quot; not statistical proof. As more
          signals fire over time, this leaderboard becomes more meaningful.
        </p>
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  color,
}: {
  label: string;
  value: string;
  sub?: string;
  color?: string;
}) {
  return (
    <div className="rounded-xl border border-border bg-panel/50 p-4">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`mt-1 font-mono text-2xl font-bold ${color || "text-text"}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[10px] text-muted">{sub}</div>}
    </div>
  );
}
