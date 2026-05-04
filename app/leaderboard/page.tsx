import { publicClient } from "@/lib/db";
import { WalletTier } from "@/components/WalletTier";
import Link from "next/link";

export const revalidate = 60;

async function getWallets() {
  const sb = publicClient();
  if (!sb) return [];
  const { data } = await sb
    .from("wallets")
    .select("address, label, pnl_30d_usd, win_rate, trades_30d, rank, last_polled_at")
    .order("rank", { ascending: true })
    .limit(100);
  return data || [];
}

function fmt$(n: number) {
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (Math.abs(n) >= 1e3) return `$${(n / 1e3).toFixed(1)}k`;
  return `$${n.toFixed(0)}`;
}

export default async function Leaderboard() {
  const wallets = await getWallets();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Wallet leaderboard</h1>
        <p className="mt-1 text-muted">
          Ranked by realized 30-day PnL across Solana, computed from on-chain trades pulled via Birdeye.
        </p>
      </div>

      <div className="glass overflow-hidden rounded-xl">
        <table className="w-full text-sm">
          <thead className="border-b border-border bg-panel2 text-left text-xs uppercase tracking-wider text-muted">
            <tr>
              <th className="px-4 py-3">#</th>
              <th className="px-4 py-3">Wallet</th>
              <th className="px-4 py-3 text-right">30d PnL</th>
              <th className="px-4 py-3 text-right">Win rate</th>
              <th className="px-4 py-3 text-right">Trades</th>
              <th className="px-4 py-3 text-right">Last polled</th>
            </tr>
          </thead>
          <tbody>
            {wallets.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-12 text-center text-muted">
                  No wallets ranked yet. Run <code className="text-accent2">npm run seed</code> and trigger the poll cron.
                </td>
              </tr>
            )}
            {wallets.map((w: any) => (
              <tr key={w.address} className="border-b border-border/50 hover:bg-panel">
                <td className="px-4 py-3 font-mono text-muted">{w.rank}</td>
                <td className="px-4 py-3">
                  <Link href={`/wallet/${w.address}`} className="flex items-center gap-3 hover:text-accent">
                    <WalletTier rank={w.rank} size="md" />
                    <div>
                      <div className="font-medium">{w.label || "Top trader"}</div>
                      <div className="font-mono text-[10px] text-muted">
                        {w.address.slice(0, 8)}…{w.address.slice(-6)}
                      </div>
                    </div>
                  </Link>
                </td>
                <td className={`px-4 py-3 text-right font-mono font-semibold ${w.pnl_30d_usd > 0 ? "text-green" : w.pnl_30d_usd < 0 ? "text-red" : "text-muted"}`}>
                  {w.pnl_30d_usd > 0 ? "+" : ""}
                  {fmt$(w.pnl_30d_usd || 0)}
                </td>
                <td className="px-4 py-3 text-right font-mono">{(w.win_rate * 100 || 0).toFixed(0)}%</td>
                <td className="px-4 py-3 text-right font-mono text-muted">{w.trades_30d || 0}</td>
                <td className="px-4 py-3 text-right text-xs text-muted">
                  {w.last_polled_at ? new Date(w.last_polled_at).toLocaleTimeString() : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
