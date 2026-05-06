/**
 * Wallet discovery — pulls Birdeye's top traders leaderboard and surfaces
 * wallets NOT already in our tracked set, so users can nominate them.
 */
import { publicClient } from "@/lib/db";
import Link from "next/link";

export const revalidate = 300;

const BASE = "https://public-api.birdeye.so";

async function loadDiscovery() {
  const apiKey = process.env.BIRDEYE_API_KEY;
  if (!apiKey) return { candidates: [], trackedCount: 0 };

  // Pull top traders from Birdeye gainers-losers leaderboard (max 10 per request on free tier)
  const res = await fetch(`${BASE}/trader/gainers-losers?type=today&sort_by=PnL&sort_type=desc&offset=0&limit=10`, {
    headers: { "x-api-key": apiKey, "x-chain": "solana" },
    next: { revalidate: 300 }
  }).catch(() => null);

  if (!res?.ok) return { candidates: [], trackedCount: 0 };
  const json = await res.json().catch(() => null);
  const items: any[] = json?.data?.items || [];

  const sb = publicClient();
  if (!sb || !items.length) return { candidates: items, trackedCount: 0 };

  const addresses = items.map((w: any) => w.address).filter(Boolean);
  const { data: tracked } = await sb.from("wallets").select("address").in("address", addresses);
  const trackedSet = new Set((tracked || []).map((w: any) => w.address));
  const { count: trackedCount } = await sb.from("wallets").select("*", { count: "exact", head: true });

  const candidates = items.map((w: any) => ({
    ...w,
    alreadyTracked: trackedSet.has(w.address)
  }));

  return { candidates, trackedCount: trackedCount || 0 };
}

function fmt$(n: number | null | undefined) {
  if (!n) return "—";
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${n < 0 ? "-" : ""}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${n < 0 ? "-" : ""}$${(abs / 1e3).toFixed(1)}k`;
  return `${n < 0 ? "-" : ""}$${abs.toFixed(0)}`;
}

export default async function DiscoverPage() {
  const { candidates, trackedCount } = await loadDiscovery();
  const untracked = candidates.filter((c: any) => !c.alreadyTracked);
  const tracked = candidates.filter((c: any) => c.alreadyTracked);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Wallet discovery</h1>
        <p className="mt-1 text-sm text-muted">
          Birdeye&apos;s top-50 traders by today&apos;s PnL. Green = already in our tracked set ({trackedCount} wallets). New ones are potential additions.
        </p>
      </div>

      {untracked.length > 0 && (
        <section>
          <div className="mb-3 flex items-center gap-2">
            <span className="rounded-full bg-accent/20 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-accent">
              Not yet tracked
            </span>
            <span className="text-xs text-muted">{untracked.length} new wallets from today&apos;s leaderboard</span>
          </div>
          <WalletTable rows={untracked} highlight />
        </section>
      )}

      {tracked.length > 0 && (
        <section>
          <div className="mb-3 text-xs font-medium uppercase tracking-wider text-muted">Already tracked</div>
          <WalletTable rows={tracked} />
        </section>
      )}

      {candidates.length === 0 && (
        <div className="glass rounded-xl p-8 text-center text-muted">No data available right now.</div>
      )}
    </div>
  );
}

function WalletTable({ rows, highlight }: { rows: any[]; highlight?: boolean }) {
  return (
    <div className="glass overflow-hidden rounded-xl">
      <table className="w-full text-sm">
        <thead className="border-b border-border bg-panel2 text-left text-xs uppercase tracking-wider text-muted">
          <tr>
            <th className="px-4 py-3">Wallet</th>
            <th className="px-4 py-3 text-right">Today PnL</th>
            <th className="px-4 py-3 text-right">Win rate</th>
            <th className="px-4 py-3 text-right">Trades</th>
            <th className="px-4 py-3 text-right"></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((w: any) => (
            <tr key={w.address} className={`border-b border-border/50 hover:bg-panel ${highlight ? "" : "opacity-60"}`}>
              <td className="px-4 py-3">
                <Link href={`/wallet/${w.address}`} className="hover:text-accent">
                  <div className="font-medium">{w.address.slice(0, 8)}…{w.address.slice(-6)}</div>
                </Link>
              </td>
              <td className={`px-4 py-3 text-right font-mono font-semibold ${(w.pnl ?? w.PnL ?? 0) >= 0 ? "text-green" : "text-red"}`}>
                {fmt$(w.pnl ?? w.PnL)}
              </td>
              <td className="px-4 py-3 text-right font-mono text-muted">
                {w.winRate != null ? `${Math.round(w.winRate * 100)}%` : "—"}
              </td>
              <td className="px-4 py-3 text-right font-mono text-muted">
                {w.tradeCount ?? w.numTrade ?? "—"}
              </td>
              <td className="px-4 py-3 text-right">
                {w.alreadyTracked ? (
                  <span className="rounded-full bg-green/10 px-2 py-0.5 text-[10px] font-bold text-green">tracked</span>
                ) : (
                  <a
                    href={`https://birdeye.so/profile/${w.address}?chain=solana`}
                    target="_blank"
                    className="text-[10px] text-accent2 hover:underline"
                  >
                    View →
                  </a>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
