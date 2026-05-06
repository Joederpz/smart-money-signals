/**
 * GET /api/debug/wallet-audit
 * Audits the tracked wallet set: who's active, who's dormant, who's actually winning.
 * Returns a composite score so we can rank and cull.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  if (!debugOk && !cronOk) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();
  const { data: wallets } = await sb.from("wallets").select("*");

  // For each wallet, count trades in last 7d and 30d
  const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  const audited = await Promise.all(
    (wallets || []).map(async (w: any) => {
      const [{ count: trades7d }, { count: trades30d }, { data: lastTrade }] = await Promise.all([
        sb.from("trades").select("*", { count: "exact", head: true }).eq("wallet", w.address).gte("block_time", since7d),
        sb.from("trades").select("*", { count: "exact", head: true }).eq("wallet", w.address).gte("block_time", since30d),
        sb.from("trades").select("block_time").eq("wallet", w.address).order("block_time", { ascending: false }).limit(1)
      ]);

      const lastTradeAt = lastTrade?.[0]?.block_time;
      const daysSinceLastTrade = lastTradeAt
        ? Math.round((Date.now() - new Date(lastTradeAt).getTime()) / (24 * 60 * 60 * 1000))
        : null;

      // Composite: pnl-weighted, but penalize dormancy heavily
      const pnl = w.pnl_30d_usd || 0;
      const winRate = w.win_rate || 0;
      const activity = trades7d || 0;
      const composite = pnl / 1000 + activity * 2 + winRate * 50;

      // Tier: hot (active winner), warm (mediocre), cold (dormant)
      const tier = (trades7d || 0) >= 5 && pnl >= 5000 ? "hot"
        : (trades7d || 0) >= 1 ? "warm"
        : "cold";

      return {
        address: w.address,
        rank: w.rank,
        pnl_30d: pnl,
        win_rate: winRate,
        trades_30d_db: w.trades_30d,
        trades_7d: trades7d || 0,
        trades_30d_actual: trades30d || 0,
        daysSinceLastTrade,
        composite: Math.round(composite),
        tier
      };
    })
  );

  audited.sort((a, b) => b.composite - a.composite);

  const hot = audited.filter((w) => w.tier === "hot");
  const warm = audited.filter((w) => w.tier === "warm");
  const cold = audited.filter((w) => w.tier === "cold");

  return NextResponse.json({
    ok: true,
    total: audited.length,
    breakdown: {
      hot: hot.length,
      warm: warm.length,
      cold: cold.length
    },
    hot: hot.slice(0, 30),
    warm: warm.slice(0, 20),
    coldSample: cold.slice(0, 10),
    coldAddresses: cold.map((w) => w.address) // for culling
  });
}
