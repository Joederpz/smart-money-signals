import { publicClient } from "@/lib/db";
import { ohlcv, safeTokenOverview } from "@/lib/birdeye";
import { notFound } from "next/navigation";
import Link from "next/link";
import { SignalReplay } from "@/components/SignalReplay";
import { Commentary } from "@/components/Commentary";
import { TradeLinks } from "@/components/TradeLinks";
import { assessRisk, tierColor, tierLabel } from "@/lib/risk";
import { formatDistanceToNow } from "date-fns";

export const revalidate = 120;

async function getSignal(id: number) {
  const sb = publicClient();
  if (!sb) return null;
  const { data } = await sb.from("signals").select("*").eq("id", id).single();
  return data;
}

async function getBuyers(signal: any) {
  const sb = publicClient();
  if (!sb) return [];
  const { data } = await sb
    .from("wallets")
    .select("address, label, rank, pnl_30d_usd, win_rate")
    .in("address", signal.buyers || []);
  return (data || []).sort((a: any, b: any) => (a.rank || 9999) - (b.rank || 9999));
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const sb = publicClient();
  if (!sb) return {};
  const { data: s } = await sb.from("signals").select("token_symbol, score, buyer_count, pnl_pct").eq("id", parseInt(id)).single();
  if (!s) return {};
  const sym = s.token_symbol || "TOKEN";
  const pnl = s.pnl_pct != null ? ` · ${s.pnl_pct > 0 ? "+" : ""}${s.pnl_pct.toFixed(1)}%` : "";
  const title = `$${sym} — Smart Money Signal · score ${Math.round(s.score)}${pnl}`;
  const desc = `${s.buyer_count} top-PnL Solana wallets bought $${sym}. See the full backtest.`;
  return {
    title,
    description: desc,
    openGraph: { title, description: desc, images: [`/api/og/signal/${id}`] },
    twitter: { card: "summary_large_image", title, description: desc, images: [`/api/og/signal/${id}`] }
  };
}

export default async function SignalReplayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const signal = await getSignal(parseInt(id));
  if (!signal) notFound();

  const [meta, buyers] = await Promise.all([
    safeTokenOverview(signal.token_address).catch(() => null),
    getBuyers(signal)
  ]);

  // Pull OHLCV from -6h to +24h around the signal time, 15m candles
  const signalTime = new Date(signal.detected_at).getTime();
  let candles: { unixTime: number; o: number; h: number; l: number; c: number; v: number }[] = [];
  try {
    const o = await ohlcv(signal.token_address, "15m", 192);
    candles = o.items || [];
  } catch {}

  const sym = signal.token_symbol || signal.token_address.slice(0, 6);
  const risk = assessRisk({
    liquidity: signal.meta?.liquidity,
    topHolderPct: signal.meta?.topHolderPct,
    v24hUSD: signal.meta?.v24hUSD
  });

  // Compute interval PnLs from OHLCV
  function pnlAt(deltaMs: number): number | null {
    const target = signalTime + deltaMs;
    if (!candles.length || !signal.price_at_signal) return null;
    const c = candles.find((c) => c.unixTime * 1000 >= target);
    if (!c) return null;
    return ((c.c - signal.price_at_signal) / signal.price_at_signal) * 100;
  }

  const pnls = {
    "1h": pnlAt(60 * 60 * 1000),
    "6h": pnlAt(6 * 60 * 60 * 1000),
    "24h": pnlAt(24 * 60 * 60 * 1000),
    now: signal.pnl_pct
  };

  return (
    <div className="space-y-6">
      <div className="glass rounded-2xl p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <Link href={`/token/${signal.token_address}`} className="text-3xl font-bold hover:text-accent">
              ${sym}
            </Link>
            {signal.token_name && <span className="ml-2 text-muted">{signal.token_name}</span>}
            <div className="mt-2 flex items-center gap-2">
              <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${tierColor(risk.tier)} border-current/30`}>
                {tierLabel(risk.tier)}
              </span>
              <span className="text-xs text-muted">
                Signal fired {formatDistanceToNow(new Date(signal.detected_at))} ago
              </span>
            </div>
          </div>
          <div className="text-right">
            <div className="font-mono text-3xl font-bold text-accent">{Math.round(signal.score)}</div>
            <div className="text-[10px] uppercase tracking-wider text-muted">score</div>
          </div>
        </div>
      </div>

      <div className="glass rounded-2xl p-6">
        <h2 className="mb-4 text-lg font-semibold">Performance receipts</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <PnlTile label="1h after" value={pnls["1h"]} />
          <PnlTile label="6h after" value={pnls["6h"]} />
          <PnlTile label="24h after" value={pnls["24h"]} />
          <PnlTile label="Now" value={pnls.now} highlight />
        </div>
      </div>

      <div className="glass rounded-2xl p-6">
        <h2 className="mb-4 text-lg font-semibold">Price action with signal marker</h2>
        <SignalReplay candles={candles} signalTime={signalTime} priceAtSignal={signal.price_at_signal} />
      </div>

      <Commentary signalId={signal.id} />

      <div className="glass rounded-2xl p-6">
        <div className="mb-3 text-xs uppercase tracking-wider text-muted">Trade ${sym}</div>
        <TradeLinks tokenAddress={signal.token_address} />
      </div>

      <div className="glass rounded-2xl p-6">
        <h2 className="mb-4 text-lg font-semibold">Who bought ({buyers.length})</h2>
        <ul className="space-y-2 text-sm">
          {buyers.map((w: any) => (
            <li key={w.address} className="flex items-center justify-between border-b border-border/50 pb-2">
              <Link href={`/wallet/${w.address}`} className="hover:text-accent">
                <div className="font-medium">{w.label || "Wallet"}</div>
                <div className="font-mono text-[10px] text-muted">
                  {w.address.slice(0, 8)}…{w.address.slice(-6)}
                </div>
              </Link>
              <div className="text-right text-xs">
                <div className="font-mono text-text">#{w.rank}</div>
                <div className="font-mono text-muted">{Math.round((w.win_rate || 0) * 100)}% win</div>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function PnlTile({ label, value, highlight }: { label: string; value: number | null; highlight?: boolean }) {
  const color = value == null ? "text-muted" : value > 0 ? "text-green" : value < 0 ? "text-red" : "text-muted";
  return (
    <div className={`rounded-lg border ${highlight ? "border-accent/40" : "border-border"} bg-panel2 p-3`}>
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`mt-1 font-mono text-xl font-bold ${color}`}>
        {value == null ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(1)}%`}
      </div>
    </div>
  );
}
