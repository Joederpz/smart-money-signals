/**
 * POST /api/debug/poll-wallet
 * Manually polls a specific wallet address for recent trades.
 * Protected by DEBUG_KEY env var.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { walletTradeHistoryBest } from "@/lib/birdeye";
import { computePnL } from "@/lib/pnl";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const address: string = body.address;
  if (!address) return NextResponse.json({ error: "address required" }, { status: 400 });

  const sb = adminClient();
  const since = Math.floor((Date.now() - 7 * 24 * 60 * 60 * 1000) / 1000); // 7 days

  try {
    const hist = await walletTradeHistoryBest(address, { limit: 100, after_time: since });
    const trades = hist.items || [];

    if (trades.length) {
      const rows = trades.map((t) => ({
        wallet: address,
        tx_hash: t.txHash,
        block_time: new Date(t.blockUnixTime * 1000).toISOString(),
        side: t.side,
        token_address: t.tokenAddress,
        token_symbol: t.tokenSymbol || null,
        amount: t.amount,
        price_usd: t.priceUsd ?? null,
        volume_usd: t.volumeUsd ?? null
      }));
      await sb.from("trades").upsert(rows, { onConflict: "wallet,tx_hash,token_address,side" });
    }

    const stats = computePnL(trades);
    await sb
      .from("wallets")
      .upsert({
        address,
        pnl_30d_usd: Math.round(stats.realizedUsd * 100) / 100,
        win_rate: Math.round(stats.winRate * 1000) / 1000,
        trades_30d: stats.totalTrades,
        last_polled_at: new Date().toISOString()
      }, { onConflict: "address" });

    // Sample of recent trades
    const recent = trades.slice(0, 5).map(t => ({
      side: t.side,
      symbol: t.tokenSymbol,
      volume: t.volumeUsd,
      time: new Date(t.blockUnixTime * 1000).toISOString()
    }));

    return NextResponse.json({
      ok: true,
      address,
      tradesFound: trades.length,
      pnl: stats.realizedUsd,
      recentTrades: recent
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message }, { status: 500 });
  }
}
