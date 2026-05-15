/**
 * Cron: refresh price + PnL on recent signals AND capture 1h/6h/24h snapshots.
 * Runs every 15 min via Hetzner worker hitting this route.
 *
 * Price sources (tried in order):
 *   1. Birdeye /defi/price — preferred when fresh (updateUnixTime < 10 min ago)
 *   2. DexScreener /tokens/{address} — fallback for stale Birdeye or pump.fun mints
 *      Birdeye doesn't actively index
 *
 * Returns per-signal write success/failure detail so refresh issues are
 * actually visible instead of being silently swallowed.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { tokenPrice, multipleTokenPrices } from "@/lib/birdeye";
import { dexScreenerStats } from "@/lib/dexscreener";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const HOUR = 60 * 60 * 1000;
const BIRDEYE_STALE_SECONDS = 1800; // 30 min — Birdeye updates non-trending tokens at variable cadence; 30 min is the practical "fresh enough" floor before we fall back to DexScreener

type PriceResult = { value: number; source: "birdeye" | "dexscreener" | "stale-birdeye" };

/**
 * Per-signal price lookup. Accepts an OPTIONAL pre-fetched birdeye map from
 * multi_price so we don't hit the per-token endpoint 100x per run. When
 * the map has a fresh entry for this address, that's used directly; otherwise
 * we fall back to single-token Birdeye → DexScreener → stale Birdeye.
 *
 * This collapses ~100 Birdeye calls per refresh → 1 batched call, fixing
 * the 429 rate-limit spikes when chained crons fire close together.
 */
async function getCurrentPrice(
  address: string,
  prefetched?: Map<string, { value: number; updateUnixTime?: number }>
): Promise<PriceResult | null> {
  let birdeyeValue: number | null = null;
  let birdeyeIsFresh = false;

  // 1. Try the batched multi_price result first
  const cached = prefetched?.get(address);
  if (cached?.value && cached.value > 0) {
    birdeyeValue = cached.value;
    const ageSeconds = Date.now() / 1000 - (cached.updateUnixTime || 0);
    birdeyeIsFresh = ageSeconds < BIRDEYE_STALE_SECONDS;
  } else {
    // 2. Not in batch (token wasn't returned by Birdeye) — try single-token
    try {
      const p = await tokenPrice(address);
      if (p.value && p.value > 0) {
        birdeyeValue = p.value;
        const ageSeconds = Date.now() / 1000 - (p.updateUnixTime || 0);
        birdeyeIsFresh = ageSeconds < BIRDEYE_STALE_SECONDS;
      }
    } catch {
      // Birdeye threw — birdeyeValue stays null, try DexScreener next
    }
  }

  if (birdeyeIsFresh && birdeyeValue) {
    return { value: birdeyeValue, source: "birdeye" };
  }

  // 3. DexScreener fallback for stale-Birdeye or pump.fun tokens.
  // Require >$100 pool liquidity — prices from dead/wash-traded pools are
  // unreliable. AICoin example: pumpswap pool shows $0.14 with $0 liquidity,
  // which inflated PnL to 214,000% in testing. Real pools have real liq.
  try {
    const dex = await dexScreenerStats(address);
    if (dex?.priceUsd && dex.priceUsd > 0 && (dex.liquidity ?? 0) >= 100) {
      return { value: dex.priceUsd, source: "dexscreener" };
    }
  } catch {}

  // 4. Last resort: cached stale Birdeye value if we had one
  if (birdeyeValue) {
    return { value: birdeyeValue, source: "stale-birdeye" };
  }

  return null;
}

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();
  const now = Date.now();
  const since = new Date(now - 7 * 24 * HOUR).toISOString();

  // Load all recent signals
  let signals: any[] | null = null;
  const { data: fullData, error: colError } = await sb
    .from("signals")
    .select("id, token_address, token_symbol, price_at_signal, detected_at, price_1h, price_6h, price_24h, snapshot_1h_at, snapshot_6h_at, snapshot_24h_at, peak_pct")
    .gte("detected_at", since)
    .order("detected_at", { ascending: false })
    .limit(100);

  if (colError) {
    const { data: basicData } = await sb
      .from("signals")
      .select("id, token_address, token_symbol, price_at_signal, detected_at")
      .gte("detected_at", since)
      .order("detected_at", { ascending: false })
      .limit(100);
    signals = basicData;
  } else {
    signals = fullData;
  }

  const updates: any[] = [];
  const priceFetchFailed: { id: number; symbol: string }[] = [];
  const sourceCounts: Record<string, number> = { birdeye: 0, dexscreener: 0, "stale-birdeye": 0 };

  // BATCH 1 Birdeye call instead of N — biggest single CU + rate-limit win.
  // multi_price accepts up to 100 addresses. We limit signals to 100 anyway,
  // so one call covers the whole set. If the call throws (network error,
  // CU exhaustion, 429), getCurrentPrice falls back to per-token Birdeye
  // then DexScreener as before.
  const prefetched = new Map<string, { value: number; updateUnixTime?: number }>();
  const addresses = (signals || []).map((s: any) => s.token_address);
  if (addresses.length > 0) {
    try {
      const batch = await multipleTokenPrices(addresses);
      for (const [addr, v] of Object.entries(batch || {})) {
        if (v?.value) prefetched.set(addr, { value: v.value, updateUnixTime: v.updateUnixTime });
      }
      console.log(`[refresh-prices] multi_price batched ${prefetched.size}/${addresses.length} tokens`);
    } catch (e: any) {
      console.log(`[refresh-prices] multi_price failed (will fall back per-token): ${e?.message?.slice(0, 120)}`);
    }
  }

  for (const s of signals || []) {
    const priceResult = await getCurrentPrice(s.token_address, prefetched);
    if (!priceResult) {
      priceFetchFailed.push({ id: s.id, symbol: s.token_symbol });
      continue;
    }
    const currentPrice = priceResult.value;

    // SANITY GUARD: reject prices that imply a >1000× move from price_at_signal.
    // Real memecoin pumps can be 100× (and our biggest is $ALIEN BOY at ~291×).
    // Anything beyond 1000× is mathematically a unit error, dead-pool wash trade,
    // or decimal-mismatch garbage from a corner-case DEX pair. Skipping the
    // update preserves the last valid price.
    // BUG FIX 2026-05-14: $SLOPDOME signal #604 got peak_pct = 1,021,219,196%
    // because a DEX pool returned price = $4966 vs entry $0.0004863 (10M× spike).
    // Average peak return on the homepage was reading +3,404,296%.
    if (s.price_at_signal && s.price_at_signal > 0) {
      const ratio = currentPrice / s.price_at_signal;
      if (ratio > 1000 || ratio < 0.000001) {
        priceFetchFailed.push({ id: s.id, symbol: s.token_symbol });
        console.log(`[refresh-prices] reject implausible price for ${s.token_symbol || s.id}: ${ratio.toExponential(2)}× move (entry $${s.price_at_signal} → fetched $${currentPrice})`);
        continue;
      }
    }

    sourceCounts[priceResult.source] = (sourceCounts[priceResult.source] || 0) + 1;

    const priceAtSignal = s.price_at_signal ?? currentPrice;
    const pnlNow = priceAtSignal > 0 ? ((currentPrice - priceAtSignal) / priceAtSignal) * 100 : null;
    const detectedAt = new Date(s.detected_at).getTime();
    const ageMs = now - detectedAt;

    // Track peak — only updates upward
    const existingPeak: number | null = s.peak_pct ?? null;
    const newPeak = (pnlNow != null && (existingPeak == null || pnlNow > existingPeak))
      ? pnlNow
      : existingPeak;

    const update: any = {
      id: s.id,
      price_now: currentPrice,
      pnl_pct: pnlNow,
      peak_pct: newPeak,
    };

    if (s.price_at_signal == null) {
      update.price_at_signal = currentPrice;
    }

    // 1h snapshot (55-75 min)
    if (!s.snapshot_1h_at && ageMs >= 55 * 60 * 1000 && ageMs < 75 * 60 * 1000) {
      update.price_1h = currentPrice;
      update.pnl_1h_pct = priceAtSignal > 0 ? ((currentPrice - priceAtSignal) / priceAtSignal) * 100 : null;
      update.snapshot_1h_at = new Date().toISOString();
    } else if (s.snapshot_1h_at && s.price_1h && priceAtSignal > 0) {
      update.pnl_1h_pct = ((s.price_1h - priceAtSignal) / priceAtSignal) * 100;
    }

    // 6h snapshot
    if (!s.snapshot_6h_at && ageMs >= 5.75 * HOUR && ageMs < 6.25 * HOUR) {
      update.price_6h = currentPrice;
      update.pnl_6h_pct = priceAtSignal > 0 ? ((currentPrice - priceAtSignal) / priceAtSignal) * 100 : null;
      update.snapshot_6h_at = new Date().toISOString();
    } else if (s.snapshot_6h_at && s.price_6h && priceAtSignal > 0) {
      update.pnl_6h_pct = ((s.price_6h - priceAtSignal) / priceAtSignal) * 100;
    }

    // 24h snapshot
    if (!s.snapshot_24h_at && ageMs >= 23.5 * HOUR && ageMs < 24.5 * HOUR) {
      update.price_24h = currentPrice;
      update.pnl_24h_pct = priceAtSignal > 0 ? ((currentPrice - priceAtSignal) / priceAtSignal) * 100 : null;
      update.snapshot_24h_at = new Date().toISOString();
    } else if (s.snapshot_24h_at && s.price_24h && priceAtSignal > 0) {
      update.pnl_24h_pct = ((s.price_24h - priceAtSignal) / priceAtSignal) * 100;
    }

    updates.push(update);
  }

  // Write updates and INSPECT each result for actual success
  const writeResults = await Promise.allSettled(
    updates.map(async (u) => {
      const { id, ...fields } = u;
      const res = await sb.from("signals").update(fields).eq("id", id);
      // Supabase JS returns {data, error} — error doesn't throw
      if (res.error) {
        return { ok: false, id, error: res.error.message } as const;
      }
      return { ok: true, id } as const;
    })
  );

  const succeeded = writeResults.filter((r) => r.status === "fulfilled" && r.value.ok).length;
  const writeFailures = writeResults
    .filter((r) => r.status === "fulfilled" && !(r.value as any).ok)
    .map((r) => (r as any).value);
  const rejectedCount = writeResults.filter((r) => r.status === "rejected").length;

  // Heartbeat so /api/debug/system-check can observe this cron's freshness.
  await sb.from("app_state").upsert({
    key: "last_price_refresh",
    value: {
      at: new Date().toISOString(),
      total: signals?.length || 0,
      fetched: updates.length,
      written: succeeded,
      sources: sourceCounts
    }
  });

  // SAFETY-NET: kick detect-signals via HTTP. See pump-scan for why we use
  // an awaited-but-aborted pattern instead of raw fire-and-forget — Vercel
  // serverless can kill pending promises on function return.
  const base = process.env.NEXT_PUBLIC_SITE_URL || `https://${process.env.VERCEL_URL || "smart-money-sol.vercel.app"}`;
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const ctrl = new AbortController();
    const kickTimer = setTimeout(() => ctrl.abort(), 2500);
    try {
      await fetch(`${base}/api/cron/detect-signals`, {
        headers: { authorization: `Bearer ${cronSecret}` },
        signal: ctrl.signal
      });
    } catch (e: any) {
      if (e?.name === "AbortError") {
        console.log("[refresh-prices] detect-signals kick: dispatched");
      } else {
        console.log(`[refresh-prices] detect-signals kick failed: ${e?.message}`);
      }
    } finally {
      clearTimeout(kickTimer);
    }
  }

  return NextResponse.json({
    ok: true,
    total_signals: signals?.length || 0,
    price_fetched: updates.length,
    price_failed: priceFetchFailed.length,
    write_succeeded: succeeded,
    write_failed: writeFailures.length,
    write_rejected: rejectedCount,
    price_sources: sourceCounts,
    snapshots: updates.filter((u) => u.snapshot_1h_at || u.snapshot_6h_at || u.snapshot_24h_at).length,
    // Include first few failures for visibility (capped to avoid leaking PII)
    sample_price_failures: priceFetchFailed.slice(0, 5),
    sample_write_failures: writeFailures.slice(0, 5),
  });
}
