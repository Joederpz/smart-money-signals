/**
 * Cron: refresh price + PnL on recent signals AND capture 1h/6h/24h snapshots.
 * Run every ~15 min via cron-job.org.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { tokenPrice } from "@/lib/birdeye";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const HOUR = 60 * 60 * 1000;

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

  // Load all recent signals — try with snapshot columns, fall back if migration not run
  let signals: any[] | null = null;
  const { data: fullData, error: colError } = await sb
    .from("signals")
    .select("id, token_address, price_at_signal, detected_at, price_1h, price_6h, price_24h, snapshot_1h_at, snapshot_6h_at, snapshot_24h_at, peak_pct")
    .gte("detected_at", since)
    .order("detected_at", { ascending: false })
    .limit(100);

  if (colError) {
    // Snapshot columns not yet added — use basic columns only
    const { data: basicData } = await sb
      .from("signals")
      .select("id, token_address, price_at_signal, detected_at")
      .gte("detected_at", since)
      .order("detected_at", { ascending: false })
      .limit(100);
    signals = basicData;
  } else {
    signals = fullData;
  }

  const updates: any[] = [];

  for (const s of signals || []) {
    let currentPrice: number | null = null;
    try {
      const p = await tokenPrice(s.token_address);
      currentPrice = p.value;
    } catch {
      continue; // skip if price fetch fails
    }

    const priceAtSignal = s.price_at_signal ?? currentPrice;
    const pnlNow = priceAtSignal ? ((currentPrice - priceAtSignal) / priceAtSignal) * 100 : null;
    const detectedAt = new Date(s.detected_at).getTime();
    const ageMs = now - detectedAt;

    // Track peak PnL — only update if current PnL beats existing peak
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

    // Backfill price_at_signal if missing
    if (s.price_at_signal == null) {
      update.price_at_signal = currentPrice;
    }

    // 1h snapshot: capture once between 55min and 75min after signal
    if (!s.snapshot_1h_at && ageMs >= 55 * 60 * 1000 && ageMs < 75 * 60 * 1000) {
      update.price_1h = currentPrice;
      update.pnl_1h_pct = priceAtSignal ? ((currentPrice - priceAtSignal) / priceAtSignal) * 100 : null;
      update.snapshot_1h_at = new Date().toISOString();
    } else if (s.snapshot_1h_at && s.price_1h && priceAtSignal) {
      // Recalculate PnL in case price_at_signal was backfilled
      update.pnl_1h_pct = ((s.price_1h - priceAtSignal) / priceAtSignal) * 100;
    }

    // 6h snapshot: capture once between 5.75h and 6.25h
    if (!s.snapshot_6h_at && ageMs >= 5.75 * HOUR && ageMs < 6.25 * HOUR) {
      update.price_6h = currentPrice;
      update.pnl_6h_pct = priceAtSignal ? ((currentPrice - priceAtSignal) / priceAtSignal) * 100 : null;
      update.snapshot_6h_at = new Date().toISOString();
    } else if (s.snapshot_6h_at && s.price_6h && priceAtSignal) {
      update.pnl_6h_pct = ((s.price_6h - priceAtSignal) / priceAtSignal) * 100;
    }

    // 24h snapshot: capture once between 23.5h and 24.5h
    if (!s.snapshot_24h_at && ageMs >= 23.5 * HOUR && ageMs < 24.5 * HOUR) {
      update.price_24h = currentPrice;
      update.pnl_24h_pct = priceAtSignal ? ((currentPrice - priceAtSignal) / priceAtSignal) * 100 : null;
      update.snapshot_24h_at = new Date().toISOString();
    } else if (s.snapshot_24h_at && s.price_24h && priceAtSignal) {
      update.pnl_24h_pct = ((s.price_24h - priceAtSignal) / priceAtSignal) * 100;
    }

    updates.push(update);
  }

  // Write updates in parallel (batched)
  const results = await Promise.allSettled(
    updates.map(async (u) => {
      const { id, ...fields } = u;
      return sb.from("signals").update(fields).eq("id", id);
    })
  );

  const succeeded = results.filter((r) => r.status === "fulfilled").length;

  return NextResponse.json({
    ok: true,
    refreshed: succeeded,
    total: updates.length,
    snapshots: updates.filter(u => u.snapshot_1h_at || u.snapshot_6h_at || u.snapshot_24h_at).length,
  });
}
