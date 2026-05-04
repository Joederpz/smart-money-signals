import { publicClient } from "@/lib/db";
import { walletPortfolio } from "@/lib/birdeye";
import { WalletBio } from "@/components/WalletBio";
import Link from "next/link";

export const revalidate = 60;

async function getWallet(address: string) {
  const sb = publicClient();
  if (!sb) return null;
  const { data } = await sb.from("wallets").select("*").eq("address", address).single();
  return data;
}

async function getRecentTrades(address: string) {
  const sb = publicClient();
  if (!sb) return [];
  const { data } = await sb
    .from("trades")
    .select("*")
    .eq("wallet", address)
    .order("block_time", { ascending: false })
    .limit(50);
  return data || [];
}

async function getPortfolio(address: string) {
  try {
    return await walletPortfolio(address);
  } catch {
    return null;
  }
}

export default async function WalletPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  const [wallet, trades, portfolio] = await Promise.all([
    getWallet(address),
    getRecentTrades(address),
    getPortfolio(address)
  ]);

  return (
    <div className="space-y-6">
      <div className="glass rounded-2xl p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold">{wallet?.label || "Wallet"}</h1>
            <div className="mt-1 font-mono text-xs text-muted">{address}</div>
          </div>
          {wallet?.rank && (
            <div className="text-right">
              <div className="font-mono text-2xl font-bold text-accent">#{wallet.rank}</div>
              <div className="text-[10px] uppercase tracking-wider text-muted">rank</div>
            </div>
          )}
        </div>

        <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-4">
          <Stat
            label="30d PnL"
            value={`${wallet?.pnl_30d_usd > 0 ? "+" : ""}$${Math.round(wallet?.pnl_30d_usd || 0).toLocaleString()}`}
            color={wallet?.pnl_30d_usd > 0 ? "text-green" : wallet?.pnl_30d_usd < 0 ? "text-red" : "text-muted"}
          />
          <Stat label="Win rate" value={`${Math.round((wallet?.win_rate || 0) * 100)}%`} />
          <Stat label="Trades 30d" value={`${wallet?.trades_30d || 0}`} />
          <Stat
            label="Portfolio"
            value={portfolio ? `$${Math.round(portfolio.totalUsd || 0).toLocaleString()}` : "—"}
          />
        </div>
      </div>

      <WalletBio address={address} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Recent trades</h2>
          {trades.length === 0 ? (
            <div className="text-sm text-muted">No trades synced yet.</div>
          ) : (
            <ul className="space-y-2 text-sm">
              {trades.map((t: any) => (
                <li
                  key={t.id}
                  className="flex items-center justify-between border-b border-border/50 pb-2"
                >
                  <Link href={`/token/${t.token_address}`} className="hover:text-accent">
                    <span className={`font-mono text-xs ${t.side === "buy" ? "text-green" : "text-red"}`}>
                      {t.side.toUpperCase()}
                    </span>
                    <span className="ml-2 font-medium">{t.token_symbol || t.token_address.slice(0, 6)}</span>
                  </Link>
                  <div className="text-right text-xs">
                    <div className="font-mono">${Math.round(t.volume_usd || 0).toLocaleString()}</div>
                    <div className="text-muted">{new Date(t.block_time).toLocaleString()}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Top holdings</h2>
          {!portfolio ? (
            <div className="text-sm text-muted">Portfolio unavailable.</div>
          ) : (
            <ul className="space-y-2 text-sm">
              {portfolio.items
                .sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0))
                .slice(0, 12)
                .map((p, i) => (
                  <li key={i} className="flex items-center justify-between border-b border-border/50 pb-2">
                    <Link href={`/token/${p.address}`} className="hover:text-accent">
                      <span className="font-medium">{p.symbol}</span>
                      <span className="ml-2 text-xs text-muted">{p.name}</span>
                    </Link>
                    <span className="font-mono">${Math.round(p.valueUsd || 0).toLocaleString()}</span>
                  </li>
                ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="rounded-lg border border-border bg-panel2 p-3">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`mt-1 font-mono text-lg font-semibold ${color || ""}`}>{value}</div>
    </div>
  );
}
