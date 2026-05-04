/**
 * Cluster view: for a given token, find the OTHER tokens its smart-money
 * buyers have been rotating into/out of recently.
 *
 * Returns top tokens those wallets have bought in the last 7 days,
 * weighted by combined volume.
 */
import { NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const revalidate = 120;

export async function GET(req: Request, { params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  const sb = publicClient();
  if (!sb) return NextResponse.json({ items: [] });

  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: buyers } = await sb
    .from("trades")
    .select("wallet")
    .eq("token_address", address)
    .eq("side", "buy")
    .gte("block_time", since);

  const wallets = Array.from(new Set((buyers || []).map((b: any) => b.wallet)));
  if (!wallets.length) return NextResponse.json({ items: [] });

  // Step 2: what other tokens did those wallets buy?
  const { data: otherBuys } = await sb
    .from("trades")
    .select("token_address, token_symbol, volume_usd, wallet")
    .in("wallet", wallets)
    .eq("side", "buy")
    .neq("token_address", address)
    .gte("block_time", since);

  const agg = new Map<
    string,
    { symbol: string | null; volume: number; buyers: Set<string>; trades: number }
  >();
  for (const t of otherBuys || []) {
    const r = agg.get(t.token_address) || {
      symbol: t.token_symbol,
      volume: 0,
      buyers: new Set(),
      trades: 0
    };
    r.volume += t.volume_usd || 0;
    r.buyers.add(t.wallet);
    r.trades += 1;
    agg.set(t.token_address, r);
  }

  const items = Array.from(agg.entries())
    .map(([address, r]) => ({
      address,
      symbol: r.symbol,
      volume: Math.round(r.volume),
      buyer_count: r.buyers.size,
      trade_count: r.trades
    }))
    .filter((x) => x.buyer_count >= 2)
    .sort((a, b) => b.buyer_count - a.buyer_count || b.volume - a.volume)
    .slice(0, 10);

  return NextResponse.json({ items, source_buyers: wallets.length });
}
