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
import { walletTradeHistoryBest } from "@/lib/birdeye";
import { computePnL } from "@/lib/pnl";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BATCH = parseInt(process.env.POLL_BATCH_SIZE || "20");  // wallets per invocation
const DELAY_MS = 1300;       // pause between wallets to respect Birdeye free tier (~1 req/sec)
const STALE_MINUTES = parseInt(process.env.POLL_STALE_MINUTES || "10"); // re-poll every 10 min — fresh CU budget after rotation
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  // Polling moved to the Hetzner-side worker (worker/poll-wallets.ts on the
  // VPS). External crons hitting this route are a no-op — return 200 so they
  // don't error-loop, but do no work and consume zero Birdeye CUs.
  // To re-enable Vercel-side polling: remove this block.
  return NextResponse.json({
    ok: true,
    moved_to: "hetzner-worker",
    note: "Polling is now handled by the SMS worker on the Hetzner VPS. This route is a no-op."
  });

  // eslint-disable-next-line no-unreachable
  const sb = adminClient();

  // Skip wallets polled recently — avoids wasting quota on fresh data
  const staleCutoff = new Date(Date.now() - STALE_MINUTES * 60 * 1000).toISOString();

  // Priority 1: top-labeled wallets (PROVEN_ALPHA, ELITE, STRONG) that are stale
  const { data: priority } = await sb
    .from("wallets")
    .select("address, last_polled_at, rank, label")
    .in("label", ["PROVEN_ALPHA", "ELITE", "STRONG"])
    .or(`last_polled_at.is.null,last_polled_at.lt.${staleCutoff}`)
    .order("last_polled_at", { ascending: true, nullsFirst: true })
    .limit(BATCH);

  // Priority 2: top-ranked or null-polled wallets to fill remaining slots
  const remaining = BATCH - (priority?.length || 0);
  const priorityAddrs = (priority || []).map((w: any) => w.address);

  const { data: rest, error } = remaining > 0
    ? await sb
        .from("wallets")
        .select("address, last_polled_at, rank, label")
        .not("address", "in", `(${priorityAddrs.length ? priorityAddrs.map((a: string) => `"${a}"`).join(",") : '""'})`)
        .or(`last_polled_at.is.null,last_polled_at.lt.${staleCutoff}`)
        .order("last_polled_at", { ascending: true, nullsFirst: true })
        .limit(remaining)
    : { data: [], error: null };

  const wallets = [...(priority || []), ...(rest || [])];
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  if (!wallets || !wallets.length) return NextResponse.json({ ok: true, polled: 0, reason: "all wallets fresh" });

  const since = Math.floor((Date.now() - 30 * 24 * 60 * 60 * 1000) / 1000);
  const results: Array<{ wallet: string; trades: number; pnl: number; winRate: number }> = [];

  for (let i = 0; i < wallets.length; i++) {
    const w = wallets[i];
    if (i > 0) await sleep(DELAY_MS);
    try {
      const hist = await walletTradeHistoryBest(w.address, { limit: 100, after_time: since });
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

  // Also fire scheduled tweets (cheap — most runs find nothing due)
  if (process.env.CRON_SECRET || process.env.DEBUG_KEY) {
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://smart-money-sol.vercel.app";
    const token = process.env.CRON_SECRET || process.env.DEBUG_KEY;
    fetch(`${baseUrl}/api/cron/scheduled-tweets`, {
      headers: { authorization: `Bearer ${token}` }
    }).catch(() => {});
  }

  // Trigger detect-signals — but only if it hasn't run in the last 3 min.
  // We check the latest signal's detected_at as a proxy for "did detect run recently?".
  // Throttling here saves Birdeye CUs (each detect run can call Birdeye 5-30x).
  if (process.env.CRON_SECRET || process.env.DEBUG_KEY) {
    const { data: lastSig } = await sb
      .from("signals")
      .select("detected_at")
      .order("detected_at", { ascending: false })
      .limit(1);
    const lastSigMinAgo = lastSig?.[0]?.detected_at
      ? (Date.now() - new Date(lastSig[0].detected_at).getTime()) / 60000
      : 999;

    // Only trigger detect if it's been > 3 min since last signal (rough proxy)
    // OR if there's likely fresh trade data worth checking
    if (lastSigMinAgo > 3 || results.some((r) => r.trades > 0)) {
      const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://smart-money-sol.vercel.app";
      const token = process.env.CRON_SECRET || process.env.DEBUG_KEY;
      fetch(`${baseUrl}/api/cron/detect-signals`, {
        headers: { authorization: `Bearer ${token}` }
      }).catch(() => {}); // intentional no-await
    }
  }

  return NextResponse.json({ ok: true, polled: results.length, results });
}
