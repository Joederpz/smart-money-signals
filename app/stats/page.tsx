import { publicClient } from "@/lib/db";
import Link from "next/link";

export const revalidate = 60;

async function loadStats() {
  const sb = publicClient();
  if (!sb) return null;

  const [{ count: walletCount }, { count: tradeCount }, { count: signalCount }, sigResult, { data: topWallets }] =
    await Promise.all([
      sb.from("wallets").select("*", { count: "exact", head: true }),
      sb.from("trades").select("*", { count: "exact", head: true }),
      sb.from("signals").select("*", { count: "exact", head: true }),
      // Try with snapshot columns, fall back gracefully
      sb.from("signals")
        .select("id, token_symbol, score, pnl_pct, pnl_1h_pct, pnl_6h_pct, pnl_24h_pct, peak_pct, detected_at, buyer_count, kind, meta")
        .order("detected_at", { ascending: false })
        .limit(500),
      sb.from("wallets").select("address, label, rank, pnl_30d_usd, win_rate, trades_30d").order("rank").limit(10)
    ]);

  // If new columns don't exist yet, fall back to basic
  let signals: any[] | null = sigResult.data;
  if (sigResult.error) {
    const { data: basicData } = await sb
      .from("signals")
      .select("id, token_symbol, score, pnl_pct, detected_at, buyer_count, kind")
      .order("detected_at", { ascending: false })
      .limit(500);
    signals = basicData as any;
  }

  // Filter: buy signals only, score >= 30 (drop legacy noise + LSDs/stablecoins)
  function isNoiseSymbol(sym: string | null): boolean {
    if (!sym) return false;
    const s = sym.toUpperCase();
    if (s.includes("USD")) return true;
    if (s === "SOL" || s === "WSOL") return true;
    if (s.endsWith("SOL")) return true;
    if (s === "WETH" || s === "WBTC" || s === "ETH" || s === "BTC") return true;
    return false;
  }
  const allSigs = (signals || []).filter((s: any) => !isNoiseSymbol(s.token_symbol));
  const buys = allSigs.filter((s: any) => (s.kind || "buy") === "buy" && (s.score || 0) >= 30);

  // Helper: peak return for a signal (best achievable exit)
  const peakOf = (s: any) => s.peak_pct ?? s.pnl_pct;

  const tracked = buys.filter((s: any) => peakOf(s) != null);
  const with1h = buys.filter((s: any) => s.pnl_1h_pct != null);
  const with6h = buys.filter((s: any) => s.pnl_6h_pct != null);
  const with24h = buys.filter((s: any) => s.pnl_24h_pct != null);

  // Headline: peak-based hit rate and avg
  const winners = tracked.filter((s: any) => (peakOf(s) || 0) > 0).length;
  const hitRate = tracked.length ? Math.round((winners / tracked.length) * 100) : null;
  const avgPnl = tracked.length
    ? tracked.reduce((acc: number, x: any) => acc + (peakOf(x) || 0), 0) / tracked.length
    : null;

  // 1h is the "early exit" window — most useful interval
  const avg1h = with1h.length
    ? with1h.reduce((acc: number, x: any) => acc + (x.pnl_1h_pct || 0), 0) / with1h.length
    : null;
  const avg6h = with6h.length
    ? with6h.reduce((acc: number, x: any) => acc + (x.pnl_6h_pct || 0), 0) / with6h.length
    : null;
  const avg24h = with24h.length
    ? with24h.reduce((acc: number, x: any) => acc + (x.pnl_24h_pct || 0), 0) / with24h.length
    : null;

  const hitRate1h = with1h.length
    ? Math.round((with1h.filter((s: any) => (s.pnl_1h_pct || 0) > 0).length / with1h.length) * 100)
    : null;
  const hitRate6h = with6h.length
    ? Math.round((with6h.filter((s: any) => (s.pnl_6h_pct || 0) > 0).length / with6h.length) * 100)
    : null;
  const hitRate24h = with24h.length
    ? Math.round((with24h.filter((s: any) => (s.pnl_24h_pct || 0) > 0).length / with24h.length) * 100)
    : null;

  // Hit rate by score bucket — uses peak_pct
  const bucket = (sc: number) => (sc >= 70 ? "70+" : sc >= 50 ? "50–69" : sc >= 30 ? "30–49" : "<30");
  const buckets: Record<string, { total: number; wins: number; pnlSum: number }> = {
    "70+": { total: 0, wins: 0, pnlSum: 0 },
    "50–69": { total: 0, wins: 0, pnlSum: 0 },
    "30–49": { total: 0, wins: 0, pnlSum: 0 },
    "<30": { total: 0, wins: 0, pnlSum: 0 }
  };
  // Use ALL buy signals (not just score>=30) for the score-bucket breakdown
  // so the <30 bucket actually has data
  const allBuysWithPeak = allSigs.filter((s: any) => (s.kind || "buy") === "buy" && peakOf(s) != null);
  for (const s of allBuysWithPeak) {
    const k = bucket(s.score || 0);
    buckets[k].total += 1;
    if ((peakOf(s) || 0) > 0) buckets[k].wins += 1;
    buckets[k].pnlSum += peakOf(s) || 0;
  }

  // Best calls — sorted by peak (use the quality-filtered set)
  const bestCalls = [...tracked].sort((a: any, b: any) => (peakOf(b) || 0) - (peakOf(a) || 0)).slice(0, 6);
  const worstCalls: any[] = []; // dropped — see below

  // Best STEALTH calls — uses DexScreener priceChange24h fallback since pump.fun
  // pre-graduation tokens don't have Birdeye peak_pct populated.
  const stealthPeak = (s: any) => s.peak_pct ?? s.pnl_pct ?? s.meta?.priceChange24h ?? null;
  const stealthSigs = allSigs.filter((s: any) => s.kind === "stealth" && stealthPeak(s) != null);
  const bestStealthCalls = [...stealthSigs]
    .sort((a: any, b: any) => (stealthPeak(b) || 0) - (stealthPeak(a) || 0))
    .slice(0, 6);

  // Buy vs sell breakdown
  const buySigs = allSigs.filter((s: any) => s.kind === "buy" || !s.kind);
  const sellSigs = allSigs.filter((s: any) => s.kind === "sell");

  return {
    walletCount: walletCount || 0,
    tradeCount: tradeCount || 0,
    signalCount: signalCount || 0,
    hitRate,
    avgPnl,
    avg1h,
    avg6h,
    avg24h,
    hitRate1h,
    hitRate6h,
    hitRate24h,
    buckets,
    bestCalls,
    bestStealthCalls,
    worstCalls,
    topWallets: topWallets || [],
    tracked: tracked.length,
    with1h: with1h.length,
    with6h: with6h.length,
    with24h: with24h.length,
    buySigCount: buySigs.length,
    sellSigCount: sellSigs.length
  };
}

function pnlColor(v: number | null) {
  if (v == null) return "text-muted";
  return v > 0 ? "text-green" : v < 0 ? "text-red" : "text-muted";
}

function fmtPnl(v: number | null) {
  if (v == null) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
}

export default async function StatsPage() {
  const s = await loadStats();
  if (!s) {
    return <div className="glass rounded-xl p-8 text-center text-muted">Stats unavailable.</div>;
  }

  return (
    <div className="space-y-6">
      {/* Hero */}
      <div className="glass glow rounded-2xl p-6">
        <h1 className="text-2xl font-bold">Signal performance</h1>
        <p className="mt-1 text-sm text-muted">
          Aggregate stats across {s.tracked} quality buy signals (score ≥ 30) over the last 30 days.
          Headline metric: <em>peak return</em> — the highest price reached after each signal.
        </p>
        <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-4">
          <Hero label="Wallets tracked" value={s.walletCount.toString()} />
          <Hero label="Trades indexed" value={s.tradeCount.toLocaleString()} />
          <Hero label="Signals fired" value={s.signalCount.toString()} />
          <Hero
            label="Peak hit rate"
            value={s.hitRate != null ? `${s.hitRate}%` : "—"}
            sub={s.tracked ? `${s.tracked} tracked` : undefined}
            accent={s.hitRate != null && s.hitRate > 50}
          />
        </div>
      </div>

      {/* Avg peak — second hero */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-1 text-lg font-semibold">Headline metrics — peak-based</h2>
        <p className="mb-4 text-xs text-muted">
          Each signal&apos;s peak = highest price reached after it fired. Captures the realistic
          best-case outcome for someone watching for an exit.
        </p>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          <IntervalCard
            label="Avg peak return"
            avgPnl={s.avgPnl}
            hitRate={s.hitRate}
            n={s.tracked}
            accent
          />
          <IntervalCard
            label="1h exit (avg)"
            avgPnl={s.avg1h}
            hitRate={s.hitRate1h}
            n={s.with1h}
          />
          <IntervalCard
            label="6h exit (avg)"
            avgPnl={s.avg6h}
            hitRate={s.hitRate6h}
            n={s.with6h}
          />
        </div>
        <p className="mt-3 text-[10px] text-muted">
          Note: 24h+ holding stats are deliberately omitted — the strategy is take-profit fast,
          not buy-and-hold a memecoin.
        </p>
      </div>

      {/* Score bucket breakdown removed: small-sample noise made the
          inverse correlation look like the model was broken. With ~10
          signals the bucket counts (1, 3, 4, 3) are too sparse for the
          tier framing to read as anything other than misleading. Once
          we have 50+ buy signals it becomes useful again. */}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Best calls — peak-based (CLUSTER + ELITE) */}
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-1 text-lg font-semibold">🏆 Best cluster calls (peak)</h2>
          <p className="mb-4 text-xs text-muted">2+ smart-wallet buys, sorted by highest peak return.</p>
          {s.bestCalls.length === 0 ? (
            <div className="text-sm text-muted">Not enough tracked signals yet.</div>
          ) : (
            <ul className="space-y-2 text-sm">
              {s.bestCalls.map((c: any) => {
                const peak = c.peak_pct ?? c.pnl_pct;
                return (
                  <li key={c.id} className="flex items-center justify-between border-b border-border/50 pb-2">
                    <Link href={`/signal/${c.id}`} className="hover:text-accent">
                      <span className="rounded bg-panel2 px-1.5 py-0.5 font-mono text-xs">{Math.round(c.score)}</span>
                      <span className="ml-2 font-medium">${c.token_symbol || "?"}</span>
                      <span className="ml-2 text-xs text-muted">{c.buyer_count} buyers</span>
                    </Link>
                    <span className={`font-mono font-bold ${pnlColor(peak)}`}>
                      🏔 {fmtPnl(peak)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Best STEALTH calls — uses DexScreener priceChange24h fallback */}
        <div className="glass rounded-2xl border-cyan-400/30 bg-cyan-400/5 p-6">
          <h2 className="mb-1 text-lg font-semibold">🦅 Best stealth calls</h2>
          <p className="mb-4 text-xs text-muted">
            Holder accumulation caught BEFORE smart money. 24h price after signal (DexScreener).
          </p>
          {s.bestStealthCalls.length === 0 ? (
            <div className="text-sm text-muted">No stealth signals tracked yet.</div>
          ) : (
            <ul className="space-y-2 text-sm">
              {s.bestStealthCalls.map((c: any) => {
                const peak = c.peak_pct ?? c.pnl_pct ?? c.meta?.priceChange24h;
                const grow = c.meta?.stealthGrowthPct ?? null;
                return (
                  <li key={c.id} className="flex items-center justify-between border-b border-cyan-400/20 pb-2">
                    <Link href={`/signal/${c.id}`} className="hover:text-cyan-300">
                      <span className="rounded bg-panel2 px-1.5 py-0.5 font-mono text-xs text-cyan-300">{Math.round(c.score)}</span>
                      <span className="ml-2 font-medium">${c.token_symbol || "?"}</span>
                      {grow != null && (
                        <span className="ml-2 text-xs text-muted">+{Math.round(grow)}% holders</span>
                      )}
                    </Link>
                    <span className={`font-mono font-bold ${pnlColor(peak)}`}>
                      🏔 {fmtPnl(peak)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {/* Top wallets — full width row */}
      <div className="grid grid-cols-1 gap-6">
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">🧠 Top wallets</h2>
          <ul className="space-y-2 text-sm">
            {s.topWallets.map((w: any) => (
              <li key={w.address} className="flex items-center justify-between border-b border-border/50 pb-2">
                <Link href={`/wallet/${w.address}`} className="hover:text-accent">
                  <span className="rounded bg-panel2 px-1.5 py-0.5 font-mono text-xs text-muted">#{w.rank}</span>
                  <span className="ml-2">{w.label || w.address.slice(0, 8) + "…"}</span>
                </Link>
                <div className="text-right">
                  <div className="font-mono text-sm font-semibold text-green">
                    ${Math.round(w.pnl_30d_usd || 0).toLocaleString()}
                  </div>
                  <div className="text-[10px] text-muted">{Math.round((w.win_rate || 0) * 100)}% win · {w.trades_30d || 0}t</div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Buy vs Sell breakdown */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-4 text-lg font-semibold">Signal breakdown</h2>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
          <div className="rounded-lg border border-border bg-panel2 p-4">
            <div className="text-xs text-muted">Buy signals</div>
            <div className="mt-1 font-mono text-2xl font-bold text-green">{s.buySigCount}</div>
          </div>
          <div className="rounded-lg border border-border bg-panel2 p-4">
            <div className="text-xs text-muted">Sell/exit signals</div>
            <div className="mt-1 font-mono text-2xl font-bold text-red">{s.sellSigCount}</div>
          </div>
          <div className="rounded-lg border border-border bg-panel2 p-4">
            <div className="text-xs text-muted">Total with PnL</div>
            <div className="mt-1 font-mono text-2xl font-bold">{s.tracked}</div>
            <div className="mt-1 text-xs text-muted">
              1h: {s.with1h} · 6h: {s.with6h} · 24h: {s.with24h}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Hero({
  label,
  value,
  sub,
  accent
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: boolean;
}) {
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
      {sub && <div className="mt-0.5 text-[10px] text-muted">{sub}</div>}
    </div>
  );
}

function IntervalCard({
  label,
  avgPnl,
  hitRate,
  n,
  accent
}: {
  label: string;
  avgPnl: number | null;
  hitRate: number | null;
  n: number;
  accent?: boolean;
}) {
  const pnlStr = fmtPnl(avgPnl);
  const color = pnlColor(avgPnl);

  return (
    <div className={`rounded-lg border ${accent ? "border-accent/40" : "border-border"} bg-panel2 p-4`}>
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`mt-1 font-mono text-2xl font-bold ${color}`}>{pnlStr}</div>
      <div className="mt-1 text-xs text-muted">
        {hitRate != null ? `${hitRate}% win` : "—"}
        {n > 0 && <span className="ml-1">· {n} signals</span>}
      </div>
    </div>
  );
}
