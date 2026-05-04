import { publicClient } from "@/lib/db";
import Link from "next/link";

export const revalidate = 60;

async function loadCompare(a?: string, b?: string) {
  const sb = publicClient();
  if (!sb || !a || !b) return null;

  const [wa, wb, ta, tb] = await Promise.all([
    sb.from("wallets").select("address, label, rank, pnl_30d_usd, win_rate, trades_30d").eq("address", a).maybeSingle(),
    sb.from("wallets").select("address, label, rank, pnl_30d_usd, win_rate, trades_30d").eq("address", b).maybeSingle(),
    sb.from("trades").select("token_address, token_symbol, side, volume_usd").eq("wallet", a).limit(500),
    sb.from("trades").select("token_address, token_symbol, side, volume_usd").eq("wallet", b).limit(500)
  ]);

  const tokensA = new Set((ta.data || []).map((t: any) => t.token_address));
  const tokensB = new Set((tb.data || []).map((t: any) => t.token_address));
  const overlap = Array.from(tokensA).filter((t) => tokensB.has(t));

  // Find symbols for overlap
  const syms = new Map<string, string>();
  for (const t of [...(ta.data || []), ...(tb.data || [])]) {
    if (t.token_symbol && !syms.has(t.token_address)) syms.set(t.token_address, t.token_symbol);
  }

  return {
    a: wa.data,
    b: wb.data,
    aTokens: tokensA.size,
    bTokens: tokensB.size,
    overlap,
    overlapSymbols: overlap.map((t) => ({ address: t, symbol: syms.get(t) || t.slice(0, 6) }))
  };
}

export default async function ComparePage({
  searchParams
}: {
  searchParams: Promise<{ a?: string; b?: string }>;
}) {
  const { a, b } = await searchParams;
  const data = await loadCompare(a, b);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Wallet comparison</h1>
        <p className="mt-1 text-sm text-muted">Pick two tracked wallets and see how their accumulation overlaps.</p>
      </div>

      <form className="glass grid grid-cols-1 gap-3 rounded-xl p-4 md:grid-cols-2">
        <input
          name="a"
          defaultValue={a || ""}
          placeholder="Wallet A address"
          className="rounded-md border border-border bg-panel2 px-3 py-2 text-sm font-mono outline-none focus:border-accent"
        />
        <input
          name="b"
          defaultValue={b || ""}
          placeholder="Wallet B address"
          className="rounded-md border border-border bg-panel2 px-3 py-2 text-sm font-mono outline-none focus:border-accent"
        />
        <button className="md:col-span-2 rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
          Compare
        </button>
      </form>

      {data && (data.a || data.b) && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <WalletColumn label="Wallet A" w={data.a} count={data.aTokens} />
          <WalletColumn label="Wallet B" w={data.b} count={data.bTokens} />
        </div>
      )}

      {data && (
        <div className="glass rounded-2xl p-6">
          <div className="mb-4 flex items-baseline justify-between">
            <h2 className="text-lg font-semibold">Overlap</h2>
            <span className="text-xs text-muted">
              {data.overlap.length} shared tokens
              {data.aTokens && data.bTokens
                ? ` · Jaccard ${(((data.overlap.length / (data.aTokens + data.bTokens - data.overlap.length)) * 100) || 0).toFixed(1)}%`
                : ""}
            </span>
          </div>
          {data.overlap.length === 0 ? (
            <div className="text-sm text-muted">No shared tokens — these wallets are trading completely different things.</div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {data.overlapSymbols.slice(0, 50).map((t) => (
                <Link
                  key={t.address}
                  href={`/token/${t.address}`}
                  className="rounded-md border border-accent/30 bg-accent/5 px-2.5 py-1 text-xs hover:bg-accent/10"
                >
                  ${t.symbol}
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function WalletColumn({ label, w, count }: { label: string; w: any; count: number }) {
  if (!w) {
    return (
      <div className="glass rounded-xl p-4 text-sm text-muted">
        {label}: not in tracked set
      </div>
    );
  }
  return (
    <div className="glass rounded-xl p-4">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <Link href={`/wallet/${w.address}`} className="mt-1 block text-base font-semibold hover:text-accent">
        {w.label || "Wallet"} <span className="text-muted">#{w.rank}</span>
      </Link>
      <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
        <div>
          <div className="text-muted">30d PnL</div>
          <div className={`font-mono ${w.pnl_30d_usd > 0 ? "text-green" : w.pnl_30d_usd < 0 ? "text-red" : ""}`}>
            ${Math.round(w.pnl_30d_usd || 0).toLocaleString()}
          </div>
        </div>
        <div>
          <div className="text-muted">Win rate</div>
          <div className="font-mono">{Math.round((w.win_rate || 0) * 100)}%</div>
        </div>
        <div>
          <div className="text-muted">Tokens</div>
          <div className="font-mono">{count}</div>
        </div>
      </div>
    </div>
  );
}
