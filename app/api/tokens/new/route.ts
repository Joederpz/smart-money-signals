/**
 * GET /api/tokens/new
 * Returns trending tokens cross-referenced with our signals.
 * Uses /defi/token_trending (available on free tier).
 */
import { NextRequest, NextResponse } from "next/server";
import { trendingTokens } from "@/lib/birdeye";
import { publicClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const limit = Math.min(parseInt(searchParams.get("limit") || "20"), 50);

  try {
    const { tokens } = await trendingTokens(limit, 0);

    const sb = publicClient();
    let signalMap: Record<string, { id: number; score: number; buyer_count: number }> = {};
    let tradeMap: Record<string, number> = {};

    if (sb && tokens.length) {
      const addrs = tokens.map((t: any) => t.address).filter(Boolean);
      const [sigRes, tradeRes] = await Promise.all([
        sb.from("signals").select("token_address, id, score, buyer_count")
          .in("token_address", addrs)
          .order("score", { ascending: false }),
        sb.from("trades").select("token_address")
          .in("token_address", addrs)
          .gte("block_time", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
      ]);

      for (const s of sigRes.data || []) {
        if (!signalMap[s.token_address]) signalMap[s.token_address] = s;
      }
      for (const t of tradeRes.data || []) {
        tradeMap[t.token_address] = (tradeMap[t.token_address] || 0) + 1;
      }
    }

    const enriched = tokens.map((t: any) => ({
      address: t.address,
      symbol: t.symbol,
      name: t.name,
      price: t.price,
      priceChange24h: t.priceChange24hPercent,
      liquidity: t.liquidity,
      rank: t.rank,
      logoURI: t.logoURI,
      hasSignal: !!signalMap[t.address],
      signalScore: signalMap[t.address]?.score ?? null,
      signalId: signalMap[t.address]?.id ?? null,
      smartMoneyTrades24h: tradeMap[t.address] || 0
    }));

    return NextResponse.json({ ok: true, items: enriched, count: enriched.length });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message }, { status: 500 });
  }
}
