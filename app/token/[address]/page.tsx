import { publicClient } from "@/lib/db";
import { safeTokenOverview, ohlcv } from "@/lib/birdeye";
import { notFound } from "next/navigation";
import Link from "next/link";
import { PriceChart } from "@/components/PriceChart";
import { Commentary } from "@/components/Commentary";
import { Rotation } from "@/components/Rotation";
import { TradeLinks } from "@/components/TradeLinks";

export const revalidate = 60;

export async function generateMetadata({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  const sb = publicClient();
  if (!sb) return {};
  const { data: signal } = await sb
    .from("signals")
    .select("id, token_symbol, buyer_count, score")
    .eq("token_address", address)
    .order("detected_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!signal) return {};
  const sym = signal.token_symbol || address.slice(0, 6);
  const title = `$${sym} — Smart Money Signal · score ${Math.round(signal.score)}`;
  const desc = `${signal.buyer_count} top-PnL Solana wallets bought $${sym}. Live on Smart Money Signals.`;
  const ogUrl = `/api/og/signal/${signal.id}`;
  return {
    title,
    description: desc,
    openGraph: { title, description: desc, images: [ogUrl] },
    twitter: { card: "summary_large_image", title, description: desc, images: [ogUrl] }
  };
}

async function getToken(address: string) {
  const meta = await safeTokenOverview(address).catch(() => null);
  let candles: any[] = [];
  try {
    const o = await ohlcv(address, "15m", 96);
    candles = (o.items || []).map((c) => ({ t: c.unixTime * 1000, c: c.c }));
  } catch {}
  return { meta, candles };
}

async function getSignalsForToken(address: string) {
  const sb = publicClient();
  if (!sb) return [];
  const { data } = await sb
    .from("signals")
    .select("*")
    .eq("token_address", address)
    .order("detected_at", { ascending: false })
    .limit(20);
  return data || [];
}

async function getBuyersForToken(address: string) {
  const sb = publicClient();
  if (!sb) return [];
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data } = await sb
    .from("trades")
    .select("wallet, block_time, volume_usd, price_usd, wallets!inner(label, rank, pnl_30d_usd)")
    .eq("token_address", address)
    .eq("side", "buy")
    .gte("block_time", since)
    .order("block_time", { ascending: false })
    .limit(30);
  return data || [];
}

export default async function TokenPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  const [{ meta, candles }, signals, buyers] = await Promise.all([
    getToken(address),
    getSignalsForToken(address),
    getBuyersForToken(address)
  ]);

  if (!meta && signals.length === 0) notFound();

  const sym = meta?.symbol || address.slice(0, 6);
  const name = meta?.name || "";
  const price = meta?.price;
  const change = meta?.priceChange24hPercent;

  return (
    <div className="space-y-6">
      <div className="glass rounded-2xl p-6">
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="flex items-baseline gap-3">
              <h1 className="text-3xl font-bold">${sym}</h1>
              {name && <span className="text-muted">{name}</span>}
            </div>
            <div className="mt-1 font-mono text-xs text-muted">{address}</div>
          </div>
          <div className="text-right">
            {price != null && (
              <div className="font-mono text-2xl font-bold">${price.toPrecision(4)}</div>
            )}
            {change != null && (
              <div className={`text-sm ${change >= 0 ? "text-green" : "text-red"}`}>
                {change >= 0 ? "+" : ""}
                {change.toFixed(2)}% (24h)
              </div>
            )}
          </div>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-4">
          <Stat label="Liquidity" value={meta?.liquidity ? `$${Math.round(meta.liquidity).toLocaleString()}` : "—"} />
          <Stat label="Market cap" value={meta?.marketCap ? `$${Math.round(meta.marketCap).toLocaleString()}` : "—"} />
          <Stat label="24h vol" value={meta?.v24hUSD ? `$${Math.round(meta.v24hUSD).toLocaleString()}` : "—"} />
          <Stat label="Signals" value={signals.length.toString()} />
        </div>

        <div className="mt-6">
          <div className="mb-2 text-xs uppercase tracking-wider text-muted">Trade now</div>
          <TradeLinks tokenAddress={address} />
        </div>
        <div className="mt-4 flex flex-wrap gap-2 text-xs">
          <a
            href={`https://birdeye.so/token/${address}?chain=solana`}
            target="_blank"
            className="text-muted hover:text-accent2"
          >
            Birdeye →
          </a>
          <span className="text-muted">·</span>
          <a
            href={`https://dexscreener.com/solana/${address}`}
            target="_blank"
            className="text-muted hover:text-accent2"
          >
            Dexscreener →
          </a>
        </div>
      </div>

      {signals[0]?.id && <Commentary signalId={signals[0].id} />}

      {candles.length > 0 && (
        <div className="glass rounded-2xl p-6">
          <div className="mb-4 text-sm font-semibold">24h price (15m candles)</div>
          <PriceChart data={candles} />
        </div>
      )}

      <Rotation tokenAddress={address} />

      <div className="glass rounded-2xl p-4 text-center text-sm text-muted">
        <a
          href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(
            `🚨 Smart Money Signal: $${meta?.symbol || address.slice(0, 6)} — multiple top Solana wallets just bought.`
          )}&url=${encodeURIComponent(`https://smart-money-sol.vercel.app/token/${address}`)}`}
          target="_blank"
          className="inline-flex items-center gap-2 rounded-md border border-border bg-panel px-4 py-2 hover:border-accent hover:text-text"
        >
          Share this signal on X →
        </a>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Smart-money buys (24h)</h2>
          {buyers.length === 0 ? (
            <div className="text-sm text-muted">No tracked-wallet buys in the last 24h.</div>
          ) : (
            <ul className="space-y-2 text-sm">
              {buyers.map((b: any, i: number) => (
                <li key={i} className="flex items-center justify-between border-b border-border/50 pb-2">
                  <Link href={`/wallet/${b.wallet}`} className="hover:text-accent">
                    <span className="font-medium">{b.wallets?.label || "Wallet"}</span>
                    <span className="ml-2 font-mono text-[10px] text-muted">
                      {b.wallet.slice(0, 6)}…{b.wallet.slice(-4)}
                    </span>
                  </Link>
                  <div className="text-right text-xs">
                    <div className="font-mono text-text">
                      ${Math.round(b.volume_usd || 0).toLocaleString()}
                    </div>
                    <div className="text-muted">
                      {new Date(b.block_time).toLocaleTimeString()}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Signal history</h2>
          {signals.length === 0 ? (
            <div className="text-sm text-muted">No signals yet for this token.</div>
          ) : (
            <ul className="space-y-2 text-sm">
              {signals.map((s: any) => (
                <li key={s.id} className="flex items-center justify-between border-b border-border/50 pb-2">
                  <div>
                    <span className="font-mono font-semibold">{Math.round(s.score)}</span>
                    <span className="ml-3 text-muted">
                      {new Date(s.detected_at).toLocaleString()}
                    </span>
                  </div>
                  {s.pnl_pct != null && (
                    <span className={s.pnl_pct >= 0 ? "text-green" : "text-red"}>
                      {s.pnl_pct >= 0 ? "+" : ""}
                      {s.pnl_pct.toFixed(1)}%
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-panel2 p-3">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className="mt-1 font-mono text-sm font-semibold">{value}</div>
    </div>
  );
}
