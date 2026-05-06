/**
 * GET /api/health
 * Public health check endpoint. Returns DB status, signal pipeline health,
 * and key counters. Used by uptime monitors and cron-job.org alert checks.
 */
import { NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const start = Date.now();
  const sb = publicClient();

  if (!sb) {
    return NextResponse.json({ ok: false, error: "DB not configured" }, { status: 503 });
  }

  try {
    const since1h = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const [
      { count: signals1h },
      { count: signals24h },
      { count: trades24h },
      { count: walletCount },
      { data: lastSignal },
      { data: lastTrade },
      { data: lastPolled }
    ] = await Promise.all([
      sb.from("signals").select("*", { count: "exact", head: true }).gte("detected_at", since1h),
      sb.from("signals").select("*", { count: "exact", head: true }).gte("detected_at", since24h),
      sb.from("trades").select("*", { count: "exact", head: true }).gte("block_time", since24h),
      sb.from("wallets").select("*", { count: "exact", head: true }),
      sb.from("signals").select("detected_at, token_symbol, score").order("detected_at", { ascending: false }).limit(1),
      sb.from("trades").select("block_time, token_symbol, wallet").order("block_time", { ascending: false }).limit(1),
      sb.from("wallets").select("last_polled_at, address").order("last_polled_at", { ascending: false }).limit(1)
    ]);

    const lastSignalAge = lastSignal?.[0]
      ? Math.round((Date.now() - new Date(lastSignal[0].detected_at).getTime()) / 60000)
      : null;
    const lastTradeAge = lastTrade?.[0]
      ? Math.round((Date.now() - new Date(lastTrade[0].block_time).getTime()) / 60000)
      : null;
    const lastPollAge = lastPolled?.[0]?.last_polled_at
      ? Math.round((Date.now() - new Date(lastPolled[0].last_polled_at).getTime()) / 60000)
      : null;

    // Health flags
    const signalDrought = lastSignalAge == null || lastSignalAge > 120; // no signal in 2h
    const staleTrades = lastTradeAge == null || lastTradeAge > 240;     // no trade in 4h
    const stalePolling = lastPollAge == null || lastPollAge > 30;       // poll overdue

    const status = signalDrought || staleTrades ? "degraded" : stalePolling ? "warn" : "ok";

    return NextResponse.json({
      ok: status !== "degraded",
      status,
      latencyMs: Date.now() - start,
      pipeline: {
        lastSignalMinAgo: lastSignalAge,
        lastTradeMinAgo: lastTradeAge,
        lastPollMinAgo: lastPollAge,
        signals1h: signals1h || 0,
        signals24h: signals24h || 0,
        trades24h: trades24h || 0,
        wallets: walletCount || 0,
        signalDrought,
        staleTrades,
        stalePolling
      },
      lastSignal: lastSignal?.[0] ?? null,
      ts: new Date().toISOString()
    });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message, latencyMs: Date.now() - start }, { status: 500 });
  }
}
