/**
 * POST /api/debug/backfill-from-ohlcv
 *
 * Reconstructs price_at_signal + peak_pct for historical signals using
 * Birdeye OHLCV history. For each signal where peak_pct is null or 0:
 *   1. Fetch 15-min candles from signal time to min(signal+24h, now)
 *   2. First candle's open price = real price_at_signal at that moment
 *   3. Max high across all candles = peak price reached
 *   4. peak_pct = (peakPrice - priceAtSignal) / priceAtSignal * 100
 *
 * This recovers post-signal peak data the refresh cron couldn't track
 * (because the cron was added after most historical signals fired).
 *
 * Body: { limit?: number, dryRun?: boolean, sinceDays?: number }
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const BIRDEYE_BASE = "https://public-api.birdeye.so";

async function fetchOhlcv(
  address: string,
  fromUnix: number,
  toUnix: number,
  apiKey: string
): Promise<Array<{ unixTime: number; o: number; h: number; l: number; c: number }> | null> {
  const url = new URL(BIRDEYE_BASE + "/defi/ohlcv");
  url.searchParams.set("address", address);
  url.searchParams.set("type", "15m");
  url.searchParams.set("time_from", String(fromUnix));
  url.searchParams.set("time_to", String(toUnix));

  try {
    const res = await fetch(url.toString(), {
      headers: { "x-api-key": apiKey, "x-chain": "solana", accept: "application/json" }
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { items?: any[] } };
    return json.data?.items ?? null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!debugOk) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const limit = Math.min(body.limit || 100, 300);
  const dryRun = body.dryRun === true;
  const sinceDays = Math.min(body.sinceDays || 30, 90);

  const apiKey = process.env.BIRDEYE_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "BIRDEYE_API_KEY not set" }, { status: 500 });

  const sb = adminClient();
  const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000).toISOString();

  const { data: signals } = await sb
    .from("signals")
    .select("id, token_address, token_symbol, detected_at, price_at_signal, peak_pct, pnl_pct, kind")
    .gte("detected_at", since)
    .or("peak_pct.is.null,peak_pct.eq.0,price_at_signal.is.null")
    .order("detected_at", { ascending: false })
    .limit(limit);

  if (!signals || signals.length === 0) {
    return NextResponse.json({ ok: true, processed: 0, note: "no signals needing backfill" });
  }

  const results = {
    total: signals.length,
    updated: 0,
    no_data: 0,
    skipped_no_change: 0,
    sample_updates: [] as any[],
    sample_no_data: [] as any[]
  };

  for (const s of signals) {
    try {
      const detectedAt = Math.floor(new Date(s.detected_at).getTime() / 1000);
      // Look 24h forward, but not past now
      const lookAhead = Math.min(detectedAt + 24 * 60 * 60, Math.floor(Date.now() / 1000));
      // Pull from 30 min before signal (to catch candle containing it) through lookAhead
      const candles = await fetchOhlcv(s.token_address, detectedAt - 1800, lookAhead, apiKey);

      if (!candles || candles.length === 0) {
        results.no_data++;
        if (results.sample_no_data.length < 5) {
          results.sample_no_data.push({ id: s.id, symbol: s.token_symbol });
        }
        continue;
      }

      // Find the candle containing the signal fire time (its open is our entry price)
      let entryCandle = candles[0];
      for (const c of candles) {
        if (c.unixTime <= detectedAt) entryCandle = c;
        else break;
      }
      const priceAtSignal = entryCandle.o;

      // Max high in candles AT OR AFTER signal time
      const postSignalCandles = candles.filter((c: any) => c.unixTime >= entryCandle.unixTime);
      const peakPrice = postSignalCandles.length > 0
        ? Math.max(...postSignalCandles.map((c: any) => c.h))
        : entryCandle.h;

      const peakPct =
        priceAtSignal > 0 ? ((peakPrice - priceAtSignal) / priceAtSignal) * 100 : 0;

      const update: any = {};
      if (priceAtSignal > 0) update.price_at_signal = priceAtSignal;
      if (peakPct >= 0 || peakPct < 0) update.peak_pct = peakPct;

      if (!dryRun && Object.keys(update).length > 0) {
        await sb.from("signals").update(update).eq("id", s.id);
        results.updated++;
      } else if (Object.keys(update).length === 0) {
        results.skipped_no_change++;
      } else {
        results.updated++;
      }

      if (results.sample_updates.length < 8) {
        results.sample_updates.push({
          id: s.id,
          symbol: s.token_symbol,
          price_at: priceAtSignal,
          peak_pct: Math.round(peakPct * 10) / 10
        });
      }

      // Rate-limit Birdeye — 5 req/sec safe
      await new Promise((r) => setTimeout(r, 200));
    } catch (e: any) {
      // Skip individual errors, continue with next signal
    }
  }

  return NextResponse.json({ ok: true, dryRun, ...results });
}
