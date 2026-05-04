import { publicClient } from "@/lib/db";
import Link from "next/link";

export const revalidate = 120;

const DEFAULT_STAKE = 100; // $ per signal

async function loadSimulation(stake: number) {
  const sb = publicClient();
  if (!sb) return null;

  const { data } = await sb
    .from("signals")
    .select("id, token_symbol, score, pnl_pct, detected_at, buyer_count, kind")
    .not("pnl_pct", "is", null)
    .order("detected_at", { ascending: true })
    .limit(500);

  const signals = (data || []) as any[];
  if (!signals.length) return null;

  let balance = 0;
  let invested = 0;
  let wins = 0;
  let losses = 0;

  const timeline: { date: string; balance: number; symbol: string; pnl: number }[] = [];

  for (const s of signals) {
    const pnl = ((s.pnl_pct || 0) / 100) * stake;
    balance += pnl;
    invested += stake;
    if (pnl > 0) wins++;
    else if (pnl < 0) losses++;
    timeline.push({
      date: s.detected_at,
      balance,
      symbol: s.token_symbol || `#${s.id}`,
      pnl
    });
  }

  const best = [...signals].sort((a, b) => (b.pnl_pct || 0) - (a.pnl_pct || 0)).slice(0, 5);
  const worst = [...signals].sort((a, b) => (a.pnl_pct || 0) - (b.pnl_pct || 0)).slice(0, 3);

  return {
    signals: signals.length,
    invested,
    finalBalance: balance,
    roi: invested > 0 ? (balance / invested) * 100 : 0,
    wins,
    losses,
    hitRate: signals.length ? Math.round((wins / signals.length) * 100) : 0,
    best,
    worst,
    timeline: timeline.slice(-30) // last 30 for the mini-chart
  };
}

export default async function SimulatePage({
  searchParams
}: {
  searchParams: Promise<{ stake?: string }>;
}) {
  const { stake: stakeStr } = await searchParams;
  const stake = Math.max(1, Math.min(10000, parseFloat(stakeStr || String(DEFAULT_STAKE)) || DEFAULT_STAKE));
  const sim = await loadSimulation(stake);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Copy-trade simulator</h1>
        <p className="mt-1 text-sm text-muted">
          What if you had put <strong>${stake}</strong> into every signal we&apos;ve fired?
          Based on {sim?.signals || 0} tracked signals with known outcomes.
        </p>
      </div>

      <form className="glass flex items-center gap-3 rounded-xl p-4">
        <label className="text-sm text-muted">Stake per signal ($)</label>
        <input
          name="stake"
          type="number"
          defaultValue={stake}
          min={1}
          max={10000}
          className="w-28 rounded-md border border-border bg-panel2 px-3 py-1.5 text-sm font-mono outline-none focus:border-accent"
        />
        <button className="rounded-md bg-accent px-4 py-1.5 text-sm font-semibold text-white hover:opacity-90">
          Simulate
        </button>
      </form>

      {!sim ? (
        <div className="glass rounded-xl p-8 text-center text-muted">
          Not enough tracked signals yet — come back once some signals have resolved.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <BigStat
              label="Total invested"
              value={`$${Math.round(sim.invested).toLocaleString()}`}
            />
            <BigStat
              label="Total P&L"
              value={`${sim.finalBalance >= 0 ? "+" : ""}$${Math.round(sim.finalBalance).toLocaleString()}`}
              color={sim.finalBalance >= 0 ? "text-green" : "text-red"}
            />
            <BigStat
              label="ROI"
              value={`${sim.roi >= 0 ? "+" : ""}${sim.roi.toFixed(1)}%`}
              color={sim.roi >= 0 ? "text-green" : "text-red"}
            />
            <BigStat
              label="Hit rate"
              value={`${sim.hitRate}%`}
              sub={`${sim.wins}W / ${sim.losses}L`}
            />
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="glass rounded-2xl p-6">
              <h2 className="mb-4 text-lg font-semibold">Best calls</h2>
              <ul className="space-y-2 text-sm">
                {sim.best.map((s: any) => (
                  <li key={s.id} className="flex items-center justify-between border-b border-border/50 pb-2">
                    <Link href={`/signal/${s.id}`} className="hover:text-accent">
                      <span className="font-medium">${s.token_symbol || `#${s.id}`}</span>
                      <span className="ml-2 text-xs text-muted">score {Math.round(s.score)}</span>
                    </Link>
                    <div className="text-right">
                      <span className="font-mono font-bold text-green">
                        +{(s.pnl_pct || 0).toFixed(1)}%
                      </span>
                      <span className="ml-2 text-xs text-green">
                        +${((s.pnl_pct / 100) * stake).toFixed(0)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            <div className="glass rounded-2xl p-6">
              <h2 className="mb-4 text-lg font-semibold">Worst calls</h2>
              <ul className="space-y-2 text-sm">
                {sim.worst.map((s: any) => (
                  <li key={s.id} className="flex items-center justify-between border-b border-border/50 pb-2">
                    <Link href={`/signal/${s.id}`} className="hover:text-accent">
                      <span className="font-medium">${s.token_symbol || `#${s.id}`}</span>
                      <span className="ml-2 text-xs text-muted">score {Math.round(s.score)}</span>
                    </Link>
                    <div className="text-right">
                      <span className="font-mono font-bold text-red">
                        {(s.pnl_pct || 0).toFixed(1)}%
                      </span>
                      <span className="ml-2 text-xs text-red">
                        ${((s.pnl_pct / 100) * stake).toFixed(0)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="glass rounded-2xl p-6">
            <h2 className="mb-4 text-lg font-semibold">Running P&L — last 30 signals</h2>
            <MiniChart timeline={sim.timeline} />
          </div>

          <div className="rounded-xl border border-border/50 bg-panel/30 p-4 text-xs text-muted">
            ⚠️ Simulation uses <em>last known price</em> as the exit. Real performance depends on when you sell.
            Past performance is not indicative of future results. Not financial advice.
          </div>
        </>
      )}
    </div>
  );
}

function BigStat({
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
    <div className="glass rounded-xl p-5">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`mt-1 font-mono text-2xl font-bold ${color || "text-text"}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </div>
  );
}

function MiniChart({ timeline }: { timeline: { date: string; balance: number; pnl: number }[] }) {
  if (!timeline.length) return <div className="text-sm text-muted">No data.</div>;

  const min = Math.min(...timeline.map((t) => t.balance));
  const max = Math.max(...timeline.map((t) => t.balance));
  const range = max - min || 1;
  const h = 80;
  const w = 600;
  const step = w / Math.max(1, timeline.length - 1);

  const pts = timeline
    .map((t, i) => {
      const x = i * step;
      const y = h - ((t.balance - min) / range) * h;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const color = (timeline[timeline.length - 1]?.balance || 0) >= 0 ? "#22c55e" : "#ef4444";

  return (
    <div className="overflow-x-auto">
      <svg viewBox={`0 0 ${w} ${h + 4}`} className="w-full" style={{ height: 90 }}>
        <polyline points={pts} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
        {timeline.map((t, i) => (
          <circle
            key={i}
            cx={(i * step).toFixed(1)}
            cy={(h - ((t.balance - min) / range) * h).toFixed(1)}
            r="3"
            fill={t.pnl >= 0 ? "#22c55e" : "#ef4444"}
          />
        ))}
      </svg>
      <div className="mt-2 flex justify-between text-[10px] text-muted">
        <span>{new Date(timeline[0].date).toLocaleDateString()}</span>
        <span>{new Date(timeline[timeline.length - 1].date).toLocaleDateString()}</span>
      </div>
    </div>
  );
}
