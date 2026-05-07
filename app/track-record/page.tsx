/**
 * /track-record — the proof page.
 * Framed around PEAK returns (not hold-to-today), because the strategy
 * is: catch the pump early, take profit fast. Holding memecoins long-term
 * is not the play — this page shows what was achievable.
 */
import { publicClient } from "@/lib/db";
import Link from "next/link";
import { EquityCurve } from "@/components/EquityCurve";
import { BacktestSimulator } from "@/components/BacktestSimulator";

export const revalidate = 300;

type Sig = {
  id: number;
  token_symbol: string | null;
  score: number;
  pnl_pct: number | null;
  pnl_1h_pct: number | null;
  pnl_6h_pct: number | null;
  pnl_24h_pct: number | null;
  peak_pct: number | null;
  detected_at: string;
  buyer_count: number;
  kind: string | null;
  combined_volume_usd: number;
};

async function loadAll(): Promise<Sig[]> {
  const sb = publicClient();
  if (!sb) return [];
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await sb
    .from("signals")
    .select("id, token_symbol, score, pnl_pct, pnl_1h_pct, pnl_6h_pct, pnl_24h_pct, peak_pct, detected_at, buyer_count, kind, combined_volume_usd")
    .gte("detected_at", since)
    .order("detected_at", { ascending: true });
  return (data || []) as any;
}

function fmtPnl(v: number | null) {
  if (v == null) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
}

function pnlColor(v: number | null) {
  if (v == null) return "text-muted";
  return v > 0 ? "text-green" : v < 0 ? "text-red" : "text-muted";
}

export default async function TrackRecordPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string>>;
}) {
  const sp = await searchParams;
  const showAll = sp.all === "1";
  const minScore = showAll ? 0 : 30;

  const signals = await loadAll();
  // Default: only show quality buys (score >= 30) — the sub-30 noise comes from
  // legacy low-rank wallets we no longer prioritize. Append ?all=1 to see everything.
  const allBuys = signals.filter((s) => (s.kind || "buy") === "buy");
  const buys = allBuys.filter((s) => s.score >= minScore);
  const noiseCount = allBuys.length - buys.length;

  // ── Peak-based stats ────────────────────────────────────────────────────────
  const withPeak = buys.filter((s) => s.peak_pct != null || s.pnl_pct != null);
  const peakVals = withPeak.map((s) => s.peak_pct ?? s.pnl_pct ?? 0);
  const peakHitRate = peakVals.length ? Math.round((peakVals.filter((v) => v > 0).length / peakVals.length) * 100) : null;
  const avgPeak = peakVals.length ? peakVals.reduce((a, b) => a + b, 0) / peakVals.length : null;
  const bestPeak = peakVals.length ? Math.max(...peakVals) : null;
  const bestSig = withPeak.find((s) => (s.peak_pct ?? s.pnl_pct ?? 0) === bestPeak);

  // ── 1h exit stats (the recommended exit window) ─────────────────────────────
  const with1h = buys.filter((s) => s.pnl_1h_pct != null);
  const avg1h = with1h.length ? with1h.reduce((a, s) => a + (s.pnl_1h_pct ?? 0), 0) / with1h.length : null;
  const hit1h = with1h.length ? Math.round((with1h.filter((s) => (s.pnl_1h_pct ?? 0) > 0).length / with1h.length) * 100) : null;

  // ── Take-profit threshold table ─────────────────────────────────────────────
  // % of signals that reached each return level (based on peak_pct)
  const thresholds = [10, 20, 30, 50, 75, 100, 150, 200];
  const tpTable = thresholds.map((tp) => {
    const reached = withPeak.filter((s) => (s.peak_pct ?? s.pnl_pct ?? 0) >= tp).length;
    const pct = withPeak.length ? Math.round((reached / withPeak.length) * 100) : 0;
    return { tp, reached, pct };
  });

  // ── Strategy comparison (peak-based) ────────────────────────────────────────
  function strategyResult(minScore: number) {
    const filtered = buys.filter((s) => s.score >= minScore && (s.peak_pct != null || s.pnl_pct != null));
    if (!filtered.length) return { n: 0, avg: 0, hitRate: 0, totalReturn: 0 };
    const pnls = filtered.map((s) => s.peak_pct ?? s.pnl_pct ?? 0);
    const wins = pnls.filter((v) => v > 0).length;
    const compound = pnls.reduce((acc, v) => acc * (1 + v / 100), 1);
    return {
      n: filtered.length,
      avg: pnls.reduce((a, b) => a + b, 0) / filtered.length,
      hitRate: Math.round((wins / filtered.length) * 100),
      totalReturn: (compound - 1) * 100
    };
  }

  const strategies = [
    { name: "All signals", min: 0, ...strategyResult(0) },
    { name: "Score ≥ 30", min: 30, ...strategyResult(30) },
    { name: "Score ≥ 50", min: 50, ...strategyResult(50) },
    { name: "Score ≥ 70", min: 70, ...strategyResult(70) }
  ];

  // ── Equity curve ─────────────────────────────────────────────────────────────
  const curve: { t: number; equity: number; symbol: string; pnl: number }[] = [];
  let eq = 1;
  for (const s of buys) {
    const pnl = s.peak_pct ?? s.pnl_pct;
    if (pnl == null) continue;
    eq = eq * (1 + pnl / 100);
    curve.push({ t: new Date(s.detected_at).getTime(), equity: eq, symbol: s.token_symbol || "?", pnl });
  }

  // ── Best calls ───────────────────────────────────────────────────────────────
  const tracked = buys.filter((s) => s.pnl_pct != null || s.peak_pct != null);
  const best = [...tracked].sort((a, b) => (b.peak_pct ?? b.pnl_pct ?? 0) - (a.peak_pct ?? a.pnl_pct ?? 0)).slice(0, 8);

  // ── Simulator data ───────────────────────────────────────────────────────────
  const simSignals = buys
    .filter((s) => s.pnl_pct != null || s.peak_pct != null)
    .map((s) => ({ id: s.id, score: s.score, pnl: s.peak_pct ?? s.pnl_pct!, symbol: s.token_symbol, t: s.detected_at, kind: s.kind || "buy", buyers: s.buyer_count }));

  return (
    <div className="space-y-6">

      {/* Hero */}
      <div className="glass glow rounded-2xl p-8">
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-border bg-panel/50 px-3 py-1 text-xs">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green opacity-75"></span>
            <span className="relative inline-flex h-2 w-2 rounded-full bg-green"></span>
          </span>
          <span className="text-muted">
            Live track record · last 30 days · {showAll ? "all signals" : `score ≥ 30 (${buys.length} signals)`}
          </span>
        </div>
        {!showAll && noiseCount > 0 && (
          <div className="mb-3 text-xs text-muted">
            Hiding {noiseCount} legacy sub-30 score signals from old low-rank wallets.{" "}
            <Link href="/track-record?all=1" className="text-accent2 underline hover:text-accent">
              Show all
            </Link>
          </div>
        )}
        {showAll && (
          <div className="mb-3 text-xs text-muted">
            Showing all signals including sub-30 noise.{" "}
            <Link href="/track-record" className="text-accent2 underline hover:text-accent">
              Filter to quality
            </Link>
          </div>
        )}
        <h1 className="text-3xl font-bold tracking-tight md:text-4xl">
          Does it{" "}
          <span className="bg-gradient-to-r from-accent2 to-green bg-clip-text text-transparent">
            actually work?
          </span>
        </h1>
        <p className="mt-3 max-w-2xl text-muted">
          Smart money signals are <strong className="text-text">short-window momentum plays</strong> — the edge is
          being first in when elite wallets cluster-buy. The move happens in hours, not days.
          All stats below measure <em>peak return</em>: the best price reached after the signal fired.
        </p>

        <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Hero
            label="Avg peak return"
            value={avgPeak != null ? `${avgPeak > 0 ? "+" : ""}${avgPeak.toFixed(1)}%` : "—"}
            sub="best exit per signal"
            color={pnlColor(avgPeak)}
          />
          <Hero
            label="Peak hit rate"
            value={peakHitRate != null ? `${peakHitRate}%` : "—"}
            sub="signals that went green"
            color={(peakHitRate || 0) >= 50 ? "text-green" : "text-amber"}
          />
          <Hero
            label="Best call"
            value={bestPeak != null ? `+${bestPeak.toFixed(0)}%` : "—"}
            sub={bestSig?.token_symbol ? `$${bestSig.token_symbol}` : "highest peak"}
            color="text-green"
          />
          <Hero
            label="1h exit avg"
            value={avg1h != null ? fmtPnl(avg1h) : "—"}
            sub={hit1h != null ? `${hit1h}% positive at 1h` : "exit within the hour"}
            color={pnlColor(avg1h)}
          />
        </div>
      </div>

      {/* How to use — strategy explainer */}
      <div className="glass rounded-2xl border-accent/20 bg-accent/5 p-6">
        <h2 className="mb-3 font-semibold text-accent">⚡ How the strategy works</h2>
        <div className="grid gap-4 text-sm md:grid-cols-3">
          <div className="rounded-lg border border-border bg-panel2 p-4">
            <div className="mb-1 font-semibold">1. Signal fires</div>
            <div className="text-muted">2+ elite wallets (top 200 by PnL) independently buy the same token within 60 min. You get an alert with one-click buy links.</div>
          </div>
          <div className="rounded-lg border border-border bg-panel2 p-4">
            <div className="mb-1 font-semibold">2. You enter fast</div>
            <div className="text-muted">The signal is the information advantage. Speed matters — buy within minutes of the alert, not hours. Set a limit on how much you risk.</div>
          </div>
          <div className="rounded-lg border border-border bg-panel2 p-4">
            <div className="mb-1 font-semibold">3. Take profit early</div>
            <div className="text-muted">Memecoins pump fast and dump fast. The play is +20-50% in hours, not holding for days. Set a take-profit target and stick to it.</div>
          </div>
        </div>
      </div>

      {/* Take-profit threshold table */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-1 text-lg font-semibold">📊 If you had set a take-profit at…</h2>
        <p className="mb-4 text-xs text-muted">
          Based on {withPeak.length} signals with tracked peak data. How many would have hit your target?
        </p>
        <div className="grid grid-cols-4 gap-2 md:grid-cols-8">
          {tpTable.map(({ tp, reached, pct }) => (
            <div
              key={tp}
              className={`rounded-lg border p-3 text-center ${
                pct >= 60
                  ? "border-green/30 bg-green/5"
                  : pct >= 40
                  ? "border-amber/30 bg-amber/5"
                  : "border-border bg-panel2"
              }`}
            >
              <div className="text-[10px] uppercase tracking-wider text-muted">+{tp}%</div>
              <div className={`mt-1 font-mono text-xl font-bold ${pct >= 60 ? "text-green" : pct >= 40 ? "text-amber" : "text-muted"}`}>
                {pct}%
              </div>
              <div className="text-[10px] text-muted">{reached}/{withPeak.length}</div>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted">
          ↑ These are <em>peak</em> prices after signal. Real exit depends on how fast you act — earlier = closer to peak.
        </p>
      </div>

      {/* Strategy comparison */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-1 text-lg font-semibold">Strategy comparison — sell at peak</h2>
        <p className="mb-4 text-xs text-muted">
          Hypothetical equal-weight strategy: buy every qualifying signal, sell at peak. Higher score filter = fewer but higher-quality signals.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wider text-muted">
              <tr className="border-b border-border">
                <th className="pb-2 pr-4">Filter</th>
                <th className="pb-2 pr-4 text-right">Signals</th>
                <th className="pb-2 pr-4 text-right">Avg peak</th>
                <th className="pb-2 pr-4 text-right">Hit rate</th>
                <th className="pb-2 pr-4 text-right">Cumulative</th>
              </tr>
            </thead>
            <tbody>
              {strategies.map((s) => (
                <tr key={s.name} className="border-b border-border/50">
                  <td className="py-2 pr-4 font-medium">{s.name}</td>
                  <td className="py-2 pr-4 text-right font-mono text-muted">{s.n}</td>
                  <td className={`py-2 pr-4 text-right font-mono ${pnlColor(s.avg)}`}>{fmtPnl(s.avg)}</td>
                  <td className="py-2 pr-4 text-right font-mono">{s.n ? `${s.hitRate}%` : "—"}</td>
                  <td className={`py-2 pr-4 text-right font-mono font-bold ${pnlColor(s.totalReturn)}`}>
                    {fmtPnl(s.totalReturn)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Equity curve */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-1 text-lg font-semibold">Equity curve — compounding peaks</h2>
        <p className="mb-4 text-xs text-muted">
          $1 compounded across every buy signal, exiting at peak price each time. Assumes perfect execution — real results will vary.
        </p>
        <EquityCurve points={curve} />
      </div>

      {/* Best calls */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-1 text-lg font-semibold">🏆 Best calls — peak return</h2>
        <p className="mb-4 text-xs text-muted">
          The highest price reached after each signal fired. These are the moves smart money caught early.
        </p>
        {best.length === 0 ? (
          <div className="text-sm text-muted">No tracked signals yet.</div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {best.map((s) => {
              const peak = s.peak_pct ?? s.pnl_pct;
              return (
                <Link
                  key={s.id}
                  href={`/signal/${s.id}`}
                  className="flex items-center justify-between rounded-lg border border-border bg-panel2 px-4 py-3 hover:border-green/40 hover:bg-green/5 transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <span className="rounded bg-panel px-1.5 py-0.5 font-mono text-xs text-muted">{Math.round(s.score)}</span>
                    <div>
                      <span className="font-semibold">${s.token_symbol || "?"}</span>
                      <span className="ml-2 text-xs text-muted">{s.buyer_count} buyers</span>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono font-bold text-green">
                      🏔 {peak != null ? `+${peak.toFixed(0)}%` : "—"}
                    </div>
                    {s.pnl_pct != null && peak !== s.pnl_pct && (
                      <div className="text-[10px] text-muted">now {fmtPnl(s.pnl_pct)}</div>
                    )}
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </div>

      {/* Backtest simulator */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-1 text-lg font-semibold">⚡ Backtest simulator</h2>
        <p className="mb-4 text-xs text-muted">
          What if you had auto-bought every signal matching these filters, selling at peak? Drag the sliders.
        </p>
        <BacktestSimulator signals={simSignals} />
      </div>

      {/* Honest disclosure */}
      <div className="glass rounded-2xl border-amber/30 bg-amber/5 p-6 text-sm">
        <h3 className="mb-2 font-semibold text-amber">⚠ Honest caveats</h3>
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li><strong className="text-text">Peak ≠ guaranteed exit.</strong> These returns show the best price reached — not what you&apos;ll actually get. You need to be watching and act fast.</li>
          <li>Returns ignore slippage, swap fees (~0.3-1%), and the spread on low-liquidity memecoins. Subtract ~2-5% from peak for realistic estimates.</li>
          <li>Past performance doesn&apos;t guarantee future results. Memecoin markets can change fast.</li>
          <li>1h/6h/24h hold stats are <em>not</em> shown here because buy-and-hold is <em>not</em> the strategy. This is a quick-flip momentum tool.</li>
          <li>Equal-weight allocation assumed. Size your positions responsibly — never more than you can afford to lose.</li>
        </ul>
      </div>

      {/* CTA */}
      <div className="glass rounded-2xl p-6 text-center">
        <h3 className="mb-2 text-lg font-semibold">Get the next signal instantly</h3>
        <p className="mb-4 text-sm text-muted">Join the Telegram bot — every new signal delivered with one-click buy links the moment it fires.</p>
        <div className="flex flex-wrap justify-center gap-3">
          <a
            href="https://t.me/PhantomEdgeSmartMoneyBot"
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-md bg-gradient-to-r from-accent to-accent2 px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90"
          >
            🤖 Start getting alerts →
          </a>
          <a
            href="https://t.me/Smart_MoneySol"
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-md border border-accent/40 bg-accent/10 px-5 py-2.5 text-sm font-medium text-accent hover:bg-accent/20"
          >
            📡 Join community channel
          </a>
          <Link
            href="/"
            className="rounded-md border border-border bg-panel/80 px-5 py-2.5 text-sm font-medium hover:border-accent"
          >
            View live signals
          </Link>
        </div>
      </div>

    </div>
  );
}

function Hero({
  label,
  value,
  sub,
  color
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
