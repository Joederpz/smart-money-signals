import { publicClient } from "@/lib/db";
import Link from "next/link";

export const revalidate = 300;

async function loadHeatmapData() {
  const sb = publicClient();
  if (!sb) return { wallets: [], tokens: [], cells: new Map() };

  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await sb
    .from("trades")
    .select("wallet, token_address, token_symbol, volume_usd, side, wallets!inner(label, rank)")
    .eq("side", "buy")
    .gte("block_time", since)
    .gte("volume_usd", 100);

  const walletStats = new Map<string, { rank: number; label: string | null; tradeCount: number }>();
  const tokenStats = new Map<string, { symbol: string | null; buyerCount: Set<string>; volume: number }>();
  const cells = new Map<string, number>(); // "wallet|token" -> volume

  for (const t of data || []) {
    const w = (t as any).wallets;
    if (!walletStats.has(t.wallet)) {
      walletStats.set(t.wallet, { rank: w?.rank || 9999, label: w?.label || null, tradeCount: 0 });
    }
    walletStats.get(t.wallet)!.tradeCount += 1;

    if (!tokenStats.has(t.token_address)) {
      tokenStats.set(t.token_address, { symbol: t.token_symbol, buyerCount: new Set(), volume: 0 });
    }
    tokenStats.get(t.token_address)!.buyerCount.add(t.wallet);
    tokenStats.get(t.token_address)!.volume += t.volume_usd || 0;

    const key = `${t.wallet}|${t.token_address}`;
    cells.set(key, (cells.get(key) || 0) + (t.volume_usd || 0));
  }

  const wallets = Array.from(walletStats.entries())
    .sort((a, b) => a[1].rank - b[1].rank)
    .slice(0, 20);
  const tokens = Array.from(tokenStats.entries())
    .filter(([_, v]) => v.buyerCount.size >= 2)
    .sort((a, b) => b[1].buyerCount.size - a[1].buyerCount.size || b[1].volume - a[1].volume)
    .slice(0, 25);

  return { wallets, tokens, cells };
}

function color(volume: number, max: number): string {
  if (!volume) return "transparent";
  const intensity = Math.min(1, Math.log10(1 + volume) / Math.log10(1 + max));
  const alpha = 0.15 + intensity * 0.7;
  return `rgba(124, 92, 255, ${alpha})`;
}

export default async function HeatmapPage() {
  const { wallets, tokens, cells } = await loadHeatmapData();
  const maxCell = Math.max(0, ...Array.from(cells.values()));

  if (!wallets.length || !tokens.length) {
    return (
      <div className="glass rounded-xl p-8 text-center text-muted">
        Not enough overlap data yet — heatmap needs at least 2 wallets buying the same tokens.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Smart-money heatmap</h1>
        <p className="mt-1 text-sm text-muted">
          Top {wallets.length} wallets × top {tokens.length} accumulated tokens (last 7 days). Cell color = USD volume.
        </p>
      </div>

      <div className="glass overflow-x-auto rounded-2xl p-4">
        <table className="text-xs">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 bg-panel p-2 text-left text-muted">wallet ↓ / token →</th>
              {tokens.map(([addr, t]) => (
                <th
                  key={addr}
                  className="p-1 text-muted"
                  title={t.symbol || addr}
                  style={{ writingMode: "vertical-rl", maxHeight: 100 }}
                >
                  <Link href={`/token/${addr}`} className="hover:text-accent">
                    ${t.symbol || addr.slice(0, 4)}
                  </Link>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {wallets.map(([waddr, w]) => (
              <tr key={waddr}>
                <td className="sticky left-0 z-10 bg-panel p-2 font-mono">
                  <Link href={`/wallet/${waddr}`} className="hover:text-accent">
                    #{w.rank} {w.label?.slice(0, 18) || waddr.slice(0, 6)}
                  </Link>
                </td>
                {tokens.map(([taddr]) => {
                  const v = cells.get(`${waddr}|${taddr}`) || 0;
                  return (
                    <td
                      key={taddr}
                      className="border border-bg p-2 text-center font-mono text-[10px]"
                      style={{ background: color(v, maxCell) }}
                      title={v ? `$${Math.round(v).toLocaleString()}` : ""}
                    >
                      {v ? (v >= 1000 ? Math.round(v / 1000) + "k" : Math.round(v)) : ""}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
