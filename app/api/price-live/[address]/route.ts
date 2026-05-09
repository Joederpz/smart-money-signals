/**
 * Live DexScreener price lookup for a given token address.
 * Used by the LivePriceTracker client component on /signal/[id] pages
 * so users can watch a stealth pick's current state vs entry.
 *
 * Public endpoint — no auth (DexScreener data is already public).
 */
import { NextRequest, NextResponse } from "next/server";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ address: string }> }
) {
  const { address } = await params;
  if (!address || address.length < 32) {
    return NextResponse.json({ error: "invalid address" }, { status: 400 });
  }

  try {
    const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${address}`, {
      headers: { accept: "application/json" },
      cache: "no-store"
    });
    if (!res.ok) return NextResponse.json({ error: "dexscreener fetch failed" }, { status: 502 });
    const json = await res.json();
    const pairs = (json.pairs as any[]) || [];
    if (!pairs.length) return NextResponse.json({ ok: true, price: null });
    pairs.sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0));
    const p = pairs[0];
    return NextResponse.json({
      ok: true,
      price: parseFloat(p.priceUsd) || null,
      priceChange: {
        m5: p.priceChange?.m5 ?? null,
        h1: p.priceChange?.h1 ?? null,
        h6: p.priceChange?.h6 ?? null,
        h24: p.priceChange?.h24 ?? null
      },
      liquidity: p.liquidity?.usd ?? null,
      marketCap: p.marketCap ?? null,
      volume24h: p.volume?.h24 ?? null,
      symbol: p.baseToken?.symbol ?? null,
      ts: Date.now()
    });
  } catch (e: any) {
    return NextResponse.json({ error: e.message || "fetch failed" }, { status: 500 });
  }
}
