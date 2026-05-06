/**
 * Debug endpoint — shows what detectSignals() finds without persisting.
 * Now includes rejection reason for each candidate (liquidity, mcap, vol, score, dedup).
 * Protected by CRON_SECRET so it's not publicly visible.
 */
import { NextRequest, NextResponse } from "next/server";
import { detectSignals, detectTrendingSignals, scoreSignal } from "@/lib/signals";
import { safeTokenOverview } from "@/lib/birdeye";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();

  // Count trades in recent windows
  const windows = [30, 60, 120, 360, 1440];
  const tradeCounts: Record<string, number> = {};
  for (const w of windows) {
    const since = new Date(Date.now() - w * 60 * 1000).toISOString();
    const { count } = await sb
      .from("trades")
      .select("*", { count: "exact", head: true })
      .eq("side", "buy")
      .gte("block_time", since);
    tradeCounts[`${w}m`] = count || 0;
  }

  // Latest trade time
  const { data: latestTrade } = await sb
    .from("trades")
    .select("block_time, wallet, token_symbol")
    .order("block_time", { ascending: false })
    .limit(5);

  // Signal env config (what persistSignals will use)
  const minScore = parseFloat(process.env.SIGNAL_MIN_SCORE || "20");
  const minLiq = parseFloat(process.env.SIGNAL_MIN_LIQUIDITY || "25000");
  const minVol = parseFloat(process.env.SIGNAL_MIN_24H_VOL || "5000");
  const minMcap = parseFloat(process.env.SIGNAL_MIN_MARKETCAP || "50000");

  const config = {
    SIGNAL_WINDOW_MIN: process.env.SIGNAL_WINDOW_MIN || "(not set → 60)",
    SIGNAL_MIN_BUYERS: process.env.SIGNAL_MIN_BUYERS || "(not set → 2)",
    SIGNAL_MIN_SCORE: process.env.SIGNAL_MIN_SCORE || "(not set → 20)",
    SIGNAL_MIN_LIQUIDITY: process.env.SIGNAL_MIN_LIQUIDITY || "(not set → 25000)",
    SIGNAL_MIN_24H_VOL: process.env.SIGNAL_MIN_24H_VOL || "(not set → 5000)",
    SIGNAL_MIN_MARKETCAP: process.env.SIGNAL_MIN_MARKETCAP || "(not set → 50000)",
    SIGNAL_MAX_WALLET_RANK: process.env.SIGNAL_MAX_WALLET_RANK || "(not set → 30)",
    SIGNAL_MIN_WALLET_PNL_OVERRIDE: process.env.SIGNAL_MIN_WALLET_PNL_OVERRIDE || "(not set → 10000)",
  };

  // Run actual detection
  const [buyCandidates, sellCandidates, trendingCandidates] = await Promise.all([
    detectSignals("buy"),
    detectSignals("sell"),
    detectTrendingSignals()
  ]);

  // Enrich buy candidates with Birdeye meta + rejection reason
  const since6h = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const enrichedBuys = await Promise.all(
    buyCandidates.map(async (c) => {
      const score = scoreSignal(c);
      const meta = await safeTokenOverview(c.token_address).catch(() => null);

      // Check dedup
      const { data: dup } = await sb
        .from("signals")
        .select("id, detected_at")
        .eq("token_address", c.token_address)
        .eq("kind", "buy")
        .gte("detected_at", since6h)
        .limit(1);

      const rejections: string[] = [];
      if (score < minScore) rejections.push(`score ${score.toFixed(1)} < minScore ${minScore}`);
      if (dup && dup.length) rejections.push(`dedup (signaled at ${dup[0].detected_at})`);
      if (meta?.liquidity != null && meta.liquidity < minLiq) rejections.push(`liquidity $${Math.round(meta.liquidity).toLocaleString()} < $${minLiq.toLocaleString()}`);
      if (meta?.v24hUSD != null && meta.v24hUSD < minVol) rejections.push(`24hVol $${Math.round(meta.v24hUSD).toLocaleString()} < $${minVol.toLocaleString()}`);
      if (meta?.marketCap != null && meta.marketCap < minMcap) rejections.push(`mcap $${Math.round(meta.marketCap).toLocaleString()} < $${minMcap.toLocaleString()}`);

      return {
        token: c.token_symbol || c.token_address.slice(0, 12),
        address: c.token_address,
        buyers: c.buyer_count,
        volume: Math.round(c.combined_volume_usd),
        score: Math.round(score * 10) / 10,
        ranks: c.buyer_ranks,
        firstBuy: c.first_buy_time,
        meta: meta ? {
          liquidity: meta.liquidity ? Math.round(meta.liquidity) : null,
          marketCap: meta.marketCap ? Math.round(meta.marketCap) : null,
          v24hUSD: meta.v24hUSD ? Math.round(meta.v24hUSD) : null,
          price: meta.price,
        } : null,
        wouldPass: rejections.length === 0,
        rejections,
      };
    })
  );

  const scoredSells = sellCandidates
    .map((c) => ({ ...c, score: scoreSignal(c) }))
    .sort((a, b) => b.score - a.score);

  const scoredTrending = trendingCandidates
    .map((c) => ({ ...c, score: scoreSignal(c) }))
    .sort((a, b) => b.score - a.score);

  // Latest signals
  const { data: recentSignals } = await sb
    .from("signals")
    .select("id, token_symbol, score, kind, detected_at, buyer_count")
    .order("detected_at", { ascending: false })
    .limit(10);

  // Wallet polling health
  const { data: walletHealth } = await sb
    .from("wallets")
    .select("address, last_polled_at, pnl_30d_usd, rank")
    .order("last_polled_at", { ascending: false })
    .limit(10);

  const { data: staleWallets } = await sb
    .from("wallets")
    .select("address, last_polled_at")
    .lt("last_polled_at", new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString())
    .limit(5);

  return NextResponse.json({
    config,
    tradeCounts,
    latestTrades: latestTrade,
    detection: {
      buyCandidates: enrichedBuys.length,
      sellCandidates: scoredSells.length,
      trendingCandidates: scoredTrending.length,
      buyDetails: enrichedBuys.sort((a, b) => b.score - a.score),
      sellDetails: scoredSells.slice(0, 5).map((c) => ({
        token: c.token_symbol || c.token_address.slice(0, 12),
        sellers: c.buyer_count,
        score: Math.round(scoreSignal(c) * 10) / 10,
      })),
      trendingDetails: scoredTrending.slice(0, 10).map((c) => ({
        token: c.token_symbol || c.token_address.slice(0, 12),
        buyers: c.buyer_count,
        volume: Math.round(c.combined_volume_usd),
        score: Math.round(scoreSignal(c) * 10) / 10,
        ranks: c.buyer_ranks,
      })),
    },
    recentSignals,
    walletHealth: {
      recentlyPolled: walletHealth,
      staleCount: staleWallets?.length,
    },
    ts: new Date().toISOString(),
  });
}
