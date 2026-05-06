/**
 * GET /api/wallets/top-traders?type=today&limit=20
 * Returns Birdeye's top traders leaderboard, enriched with our local tracking data.
 */
import { NextRequest, NextResponse } from "next/server";
import { topTraders } from "@/lib/birdeye";
import { publicClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const type = (searchParams.get("type") || "today") as "today" | "yesterday" | "weekly" | "monthly";
  const limit = Math.min(parseInt(searchParams.get("limit") || "50"), 100);

  try {
    const { items } = await topTraders(type, "PnL", limit);

    const sb = publicClient();
    let trackedMap: Record<string, { rank: number; pnl_30d_usd: number }> = {};
    if (sb && items.length) {
      const addrs = items.map((t: any) => t.address).filter(Boolean);
      const { data } = await sb
        .from("wallets")
        .select("address, rank, pnl_30d_usd")
        .in("address", addrs);
      for (const w of data || []) trackedMap[w.address] = { rank: w.rank, pnl_30d_usd: w.pnl_30d_usd };
    }

    const enriched = items.map((t: any) => ({
      address: t.address,
      pnl: t.pnl ?? t.PnL,
      winRate: t.winRate,
      tradeCount: t.tradeCount ?? t.numTrade,
      tracked: !!trackedMap[t.address],
      rank: trackedMap[t.address]?.rank ?? null,
      pnl30d: trackedMap[t.address]?.pnl_30d_usd ?? null
    }));

    return NextResponse.json({ ok: true, type, items: enriched, count: enriched.length });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message }, { status: 500 });
  }
}
