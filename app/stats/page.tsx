import { publicClient } from "@/lib/db";
import Link from "next/link";

export const revalidate = 120;

async function loadStats() {
  const sb = publicClient();
  if (!sb) return null;

  const [{ count: walletCount }, { count: tradeCount }, { count: signalCount }, { data: signals }, { data: topWallets }] =
    await Promise.all([
      sb.from("wallets").select("*", { count: "exact", head: true }),
      sb.from("trades").select("*", { count: "exact", head: true }),
      sb.from("signals").select("*", { count: "exact", head: true }),
      sb.from("signals").select("id, token_symbol, score, pnl_pct, detected_at, buyer_count").order("detected_at", { ascending: false }).limit(500),
      sb.from("wallets").select("address, label, rank, pnl_30d_usd, win_rate").order("rank").limit(10)
    ]);

  const tracked = (signals || []).filter((s: any) => s.pnl_pct != null);
  const winners = tracked.filter((s: any) => (s.pnl_pct || 0) > 0).length;
  const hitRate = tracked.length ? Math.round((winners / tracked.length) * 100) : 0;
  const avgPnl = tracked.length ? tracked.reduce((s: number, x: any) => s + (x.pnl_pct || 0), 0) / tracked.length : 0;

  // Hit rate by score bucket
  const bucket = (sc: number) => (sc >= 70 ? "70+" : sc >= 50 ? "50-69" : sc >= 30 ? "30-49" : "<30");
  const buckets: Record<string, { total: number; wins: number; avgPnl: number }> = {
    "70+": { total: 0, wins: 0, avgPnl: 0 },
    "50-69": { total: 0, wins: 0, avgPnl: 0 },
    "30-49": { total: 0, wins: 0, avgPnl: 0 },
    "<30": { total: 0, wins: 0, avgPnl: 0 }
  };
  for (const s of tracked) {
    const k = bucket(s.score || 0);
    buckets[k].total += 1;
    if ((s.pnl_pct || 0) > 0) buckets[k].wins += 1;
    buckets[k].avgPnl += s.pnl_pct || 0;
  }
  for (const k in buckets) {
    if (buckets[k].total > 0) buckets[k].avgPnl = buckets[k].avgPnl / buckets[k].total;
  }

  // Top 5 best calls
  const bestCalls = [...tracked].sort((a: any, b: any) => (b.pnl_pct || 0) - (a.pnl_pct || 0)).slice(0, 5);

  return {
    walletCount: walletCount || 0,
    tradeCount: tradeCount || 0,
    signalCount: signalCount || 0,
    hitRate,
    avgPnl,
    buckets,
    bestCalls,
    topWallets: topWallets || [],
    tracked: tracked.length
  };
}

export default async function StatsPage() {
  const s = await loadStats();
  if (!s) {
    return <div className="glass rounded-xl p-8 text-center text-muted">Stats unavailable.</div>;
  }

  return (
    <div className="space-y-6">
      <div className="glass glow rounded-2xl p-6">
        <h1 className="text-2xl font-bold">Stats</h1>
        <p className="mt-1 text-sm text-muted">Aggregate performance across the entire signal history.</p>
        <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-4">
          <Hero label="Wallets tracked" value={s.walletCount.toString()} />
          <Hero label="Trades indexed" value={s.tradeCount.toLocaleString()} />
          <Hero label="Signals fired" value={s.signalCount.toString()} />
          <Hero label="Hit rate" value={`${s.hitRate}%`} accent />
        </div>
      </div>

      <div className="glass rounded-2xl p-6">
        <h2 className="mb-4 text-lg font-semibold">Hit rate by score bucket</h2>
        <p className="mb-4 text-xs text-muted">Higher scores should win more — that&apos;s how we know the model works.</p>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {Object.entries(s.buckets).map(([k, v]) => (
            <div key={k} className="rounded-lg border border-border bg-panel2 p-4">
              <div className="text-xs text-muted">Score {k}</div>
              <div className="mt-1 font-mono text-2xl font-bold">{v.total ? `${Math.round((v.wins / v.total) * 100)}%` : "—"}</div>
              <div className="mt-1 text-xs text-muted">
                {v.total} signals · avg {v.avgPnl > 0 ? "+" : ""}
                {v.avgPnl.toFixed(1)}%
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Best calls</h2>
          {s.bestCalls.length === 0 ? (
            <div className="text-sm text-muted">Not enough tracked signals yet.</div>
          ) : (
            <ul className="space-y-2 text-sm">
              {s.bestCalls.map((c: any) => (
                <li key={c.id} className="flex items-center justify-between border-b border-border/50 pb-2">
                  <Link href={`/signal/${c.id}`} className="hover:text-accent">
                    <span className="font-mono font-bold">{Math.round(c.score)}</span>
                    <span className="ml-3">${c.token_symbol || "?"}</span>
                    <span className="ml-2 text-xs text-muted">{c.buyer_count} buyers</span>
                  </Link>
                  <span className="font-mono font-bold text-green">+{(c.pnl_pct || 0).toFixed(0)}%</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Top wallets</h2>
          <ul className="space-y-2 text-sm">
            {s.topWallets.map((w: any) => (
              <li key={w.address} className="flex items-center justify-between border-b border-border/50 pb-2">
                <Link href={`/wallet/${w.address}`} className="hover:text-accent">
                  <span className="font-mono">#{w.rank}</span>
                  <span className="ml-3">{w.label || "Top trader"}</span>
                </Link>
                <span className="font-mono text-green">${Math.round(w.pnl_30d_usd || 0).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

function Hero({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="rounded-xl border border-border bg-panel/50 p-4">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div
        className={`mt-1 font-mono text-2xl font-bold ${
          accent ? "bg-gradient-to-r from-accent2 to-green bg-clip-text text-transparent" : "text-text"
        }`}
      >
        {value}
      </div>
    </div>
  );
}
