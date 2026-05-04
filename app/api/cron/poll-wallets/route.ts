/**
 * Cron: poll each tracked wallet for recent trades, store in DB,
 * recompute 30d PnL + rank.
 *
 * Auth: requires Authorization: Bearer ${CRON_SECRET}
 * Schedule via vercel.json (every 5 min) or external cron.
 *
 * To stay under Birdeye free-tier rate limits, we cap to N wallets per call
 * and rotate through them by oldest-polled-first.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { walletTradeHistory } from "@/lib/birdeye";
import { computePnL } from "@/lib/pnl";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BATCH = 5;             // wallets polled per invocation
const DELAY_MS = 1200;       // pause between wallets to respect Birdeye free tier (~1 req/sec)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();
  const { data: wallets, error } = await sb
    .from("wallets")
    .select("address, last_polled_at, rank")
    .order("last_polled_at", { ascending: true, nullsFirst: true })
    .limit(BATCH);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!wallets || !wallets.length) return NextResponse.json({ ok: true, polled: 0 });

  const since = Math.floor((Date.now() - 30 * 24 * 60 * 60 * 1000) / 1000);
  const results: Array<{ wallet: string; trades: number; pnl: number; winRate: number }> = [];

  for (let i = 0; i < wallets.length; i++) {
    const w = wallets[i];
    if (i > 0) await sleep(DELAY_MS);
    try {
      const hist = await walletTradeHistory(w.address, { limit: 100, after_time: since });
      const trades = hist.items || [];

      // Insert trades (idempotent via unique constraint)
      if (trades.length) {
        const rows = trades.map((t) => ({
          wallet: w.address,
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
        .update({
          pnl_30d_usd: Math.round(stats.realizedUsd * 100) / 100,
          win_rate: Math.round(stats.winRate * 1000) / 1000,
          trades_30d: stats.totalTrades,
          last_polled_at: new Date().toISOString()
        })
        .eq("address", w.address);

      results.push({
        wallet: w.address,
        trades: trades.length,
        pnl: stats.realizedUsd,
        winRate: stats.winRate
      });
    } catch (e: any) {
      results.push({ wallet: w.address, trades: -1, pnl: 0, winRate: 0 });
      console.error("poll fail", w.address, e?.message);
    }
  }

  // Recompute global rank by 30d PnL
  const { data: all } = await sb
    .from("wallets")
    .select("address, pnl_30d_usd")
    .order("pnl_30d_usd", { ascending: false });

  if (all) {
    const updates = all.map((row, i) => ({ address: row.address, rank: i + 1 }));
    // upsert ranks in chunks
    for (let i = 0; i < updates.length; i += 50) {
      await sb.from("wallets").upsert(updates.slice(i, i + 50), { onConflict: "address" });
    }
  }

  return NextResponse.json({ ok: true, polled: results.length, results });
}
