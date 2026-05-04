import { publicClient } from "@/lib/db";
import { safeTokenOverview } from "@/lib/birdeye";
import Link from "next/link";

export const revalidate = 60;

async function searchToken(q: string) {
  const sb = publicClient();
  if (!sb) return { meta: null, signals: [], buys: [] };

  const isAddress = q.length >= 32;
  const meta = isAddress ? await safeTokenOverview(q).catch(() => null) : null;

  const [{ data: signals }, { data: buys }] = await Promise.all([
    sb
      .from("signals")
      .select("*")
      .or(isAddress ? `token_address.eq.${q}` : `token_symbol.ilike.%${q}%`)
      .order("detected_at", { ascending: false })
      .limit(20),
    sb
      .from("trades")
      .select("wallet, side, token_address, token_symbol, volume_usd, block_time, wallets!inner(label, rank)")
      .or(isAddress ? `token_address.eq.${q}` : `token_symbol.ilike.%${q}%`)
      .order("block_time", { ascending: false })
      .limit(30)
  ]);

  return { meta, signals: signals || [], buys: buys || [] };
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;

  return (
    <div className="space-y-6">
      <form className="glass flex items-center gap-2 rounded-xl p-2">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search by token symbol or address (e.g. BONK or ETH9...)"
          className="flex-1 bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted"
        />
        <button className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
          Search
        </button>
      </form>

      {!q ? (
        <div className="glass rounded-xl p-8 text-center text-muted">
          Type a token symbol or address to see if smart money has touched it.
        </div>
      ) : (
        <SearchResults q={q} />
      )}
    </div>
  );
}

async function SearchResults({ q }: { q: string }) {
  const { meta, signals, buys } = await searchToken(q);

  if (!signals.length && !buys.length && !meta) {
    return (
      <div className="glass rounded-xl p-8 text-center">
        <p className="text-muted">No tracked-wallet activity for &quot;{q}&quot;.</p>
        <p className="mt-2 text-xs text-muted">
          We track ~90 top-PnL Solana wallets. If smart money hasn&apos;t bought this token, no record will exist here.
        </p>
      </div>
    );
  }

  const uniqueBuyers = new Set(buys.filter((b: any) => b.side === "buy").map((b: any) => b.wallet)).size;
  const totalVol = buys.reduce((s: number, b: any) => s + (b.volume_usd || 0), 0);

  return (
    <div className="space-y-6">
      {meta && (
        <div className="glass rounded-2xl p-6">
          <div className="flex items-baseline gap-3">
            <h1 className="text-2xl font-bold">${meta.symbol}</h1>
            <span className="text-muted">{meta.name}</span>
          </div>
          <div className="mt-1 font-mono text-xs text-muted">{meta.address}</div>
          <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Price" value={meta.price ? `$${meta.price.toPrecision(4)}` : "—"} />
            <Stat label="Liquidity" value={meta.liquidity ? `$${Math.round(meta.liquidity).toLocaleString()}` : "—"} />
            <Stat label="Mkt Cap" value={meta.marketCap ? `$${Math.round(meta.marketCap).toLocaleString()}` : "—"} />
            <Stat label="24h Vol" value={meta.v24hUSD ? `$${Math.round(meta.v24hUSD).toLocaleString()}` : "—"} />
          </div>
        </div>
      )}

      <div className="glass rounded-2xl p-6">
        <h2 className="mb-3 text-lg font-semibold">Smart-money summary</h2>
        <div className="grid grid-cols-3 gap-3 text-sm">
          <Stat label="Signals fired" value={signals.length.toString()} />
          <Stat label="Unique buyers" value={uniqueBuyers.toString()} />
          <Stat label="Total volume" value={`$${Math.round(totalVol).toLocaleString()}`} />
        </div>
      </div>

      {signals.length > 0 && (
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Signals</h2>
          <ul className="space-y-2">
            {signals.map((s: any) => (
              <li key={s.id} className="flex items-center justify-between border-b border-border/50 pb-2 text-sm">
                <Link href={`/signal/${s.id}`} className="hover:text-accent">
                  <span className="font-mono font-bold">{Math.round(s.score)}</span>
                  <span className="ml-3 text-text">${s.token_symbol || "?"}</span>
                  <span className="ml-2 text-muted">{s.buyer_count} buyers</span>
                </Link>
                <span className="text-xs text-muted">{new Date(s.detected_at).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {buys.length > 0 && (
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Recent trades</h2>
          <ul className="space-y-2 text-sm">
            {buys.slice(0, 20).map((b: any, i: number) => (
              <li key={i} className="flex items-center justify-between border-b border-border/50 pb-2">
                <div>
                  <span className={`font-mono text-xs ${b.side === "buy" ? "text-green" : "text-red"}`}>
                    {b.side.toUpperCase()}
                  </span>
                  <span className="ml-2 font-medium">${b.token_symbol || b.token_address?.slice(0, 6)}</span>
                  <Link href={`/wallet/${b.wallet}`} className="ml-3 text-xs text-muted hover:text-accent">
                    {b.wallets?.label || b.wallet.slice(0, 8)}
                  </Link>
                </div>
                <div className="text-right text-xs">
                  <div className="font-mono">${Math.round(b.volume_usd || 0).toLocaleString()}</div>
                  <div className="text-muted">{new Date(b.block_time).toLocaleTimeString()}</div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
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
