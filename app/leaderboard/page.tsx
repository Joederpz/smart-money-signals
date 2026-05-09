import { publicClient } from "@/lib/db";
import { WalletTier } from "@/components/WalletTier";
import Link from "next/link";

export const revalidate = 60;

export const metadata = {
  title: "Wallet Leaderboard · Smart Money Signals",
  description: "Top 100 Solana wallets by PnL we track. Discovered daily via Birdeye gainers-losers across 4 windows.",
  openGraph: {
    title: "Wallet Leaderboard · Smart Money Signals",
    description: "Top 100 Solana wallets by PnL. Discovered daily via Birdeye Data.",
    images: ["/api/og/home"]
  },
  twitter: { card: "summary_large_image" as const }
};

async function getWallets() {
  const sb = publicClient();
  if (!sb) return { wallets: [] as any[], totalCount: 0, totalPnl: 0, top10Pnl: 0 };
  const [{ count }, { data: top100 }, { data: all }] = await Promise.all([
    sb.from("wallets").select("*", { count: "exact", head: true }),
    sb
      .from("wallets")
      .select("address, label, pnl_30d_usd, win_rate, trades_30d, rank, last_polled_at")
      .order("rank", { ascending: true })
      .limit(100),
    sb.from("wallets").select("pnl_30d_usd, rank")
  ]);
  const allWallets = (all || []) as any[];
  const totalPnl = allWallets.reduce((s, w) => s + (w.pnl_30d_usd || 0), 0);
  const top10Pnl = allWallets
    .filter((w) => w.rank && w.rank <= 10)
    .reduce((s, w) => s + (w.pnl_30d_usd || 0), 0);
  return { wallets: top100 || [], totalCount: count || 0, totalPnl, top10Pnl };
}

function fmt$(n: number) {
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (Math.abs(n) >= 1e3) return `$${(n / 1e3).toFixed(1)}k`;
  return `$${n.toFixed(0)}`;
}

export default async function Leaderboard() {
  const { wallets, totalCount, totalPnl, top10Pnl } = await getWallets();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Wallet leaderboard</h1>
        <p className="mt-1 text-muted">
          Ranked by realized 30-day PnL across Solana. Wallet PnL computed from on-chain trades
          pulled via{" "}
          <a className="text-accent2 hover:underline" href="https://bds.birdeye.so">
            Birdeye Data API
          </a>
          .
        </p>
      </div>

      {/* Aggregate stats */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label="Wallets tracked" value={totalCount.toLocaleString()} sub="all sourced via Birdeye" />
        <StatCard
          label="Combined 30d PnL"
          value={fmt$(totalPnl)}
          sub="across all tracked wallets"
          color={totalPnl > 0 ? "text-green" : "text-red"}
        />
        <StatCard
          label="Top 10 PnL"
          value={fmt$(top10Pnl)}
          sub="elite tier"
          color="text-green"
        />
        <StatCard label="Showing" value={`Top ${wallets.length}`} sub="of all tracked" />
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

function StatCard({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="rounded-xl border border-border bg-panel/50 p-4">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`mt-1 font-mono text-2xl font-bold ${color || "text-text"}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[10px] text-muted">{sub}</div>}
    </div>
  );
}
