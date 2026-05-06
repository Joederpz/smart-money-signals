/**
 * GET /api/signals/[id]/performance
 * Returns full performance data for a specific signal including all time snapshots.
 * Gracefully handles missing snapshot columns (pre-migration).
 */
import { NextRequest, NextResponse } from "next/server";
import { publicClient } from "@/lib/db";
import { tokenPrice } from "@/lib/birdeye";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const numId = parseInt(id);
  if (isNaN(numId)) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  const sb = publicClient();
  if (!sb) return NextResponse.json({ error: "DB not configured" }, { status: 503 });

  // Try full query with snapshot columns first, fall back to basic if columns missing
  let signal: any = null;
  let hasSnapshotCols = true;

  const { data: fullData, error: fullError } = await sb
    .from("signals")
    .select(
      "id, token_address, token_symbol, detected_at, score, price_at_signal, price_now, pnl_pct, kind, buyer_count, buyers, meta, pnl_1h_pct, pnl_6h_pct, pnl_24h_pct, price_1h, price_6h, price_24h, snapshot_1h_at, snapshot_6h_at, snapshot_24h_at"
    )
    .eq("id", numId)
    .single();

  if (fullError) {
    // Could be missing columns — try basic query
    const { data: basicData, error: basicError } = await sb
      .from("signals")
      .select(
        "id, token_address, token_symbol, detected_at, score, price_at_signal, price_now, pnl_pct, kind, buyer_count, buyers, meta"
      )
      .eq("id", numId)
      .single();

    if (basicError || !basicData) {
      return NextResponse.json({ error: "signal not found" }, { status: 404 });
    }
    signal = basicData;
    hasSnapshotCols = false;
  } else {
    signal = fullData;
  }

  // Get live price
  let livePnl: number | null = signal.pnl_pct ?? null;
  let livePrice: number | null = signal.price_now ?? null;
  try {
    const p = await tokenPrice(signal.token_address);
    livePrice = p.value;
    const priceAtSignal = signal.price_at_signal;
    if (priceAtSignal && priceAtSignal > 0) {
      livePnl = ((p.value - priceAtSignal) / priceAtSignal) * 100;
    }
  } catch {}

  const ageMs = Date.now() - new Date(signal.detected_at).getTime();
  const H = 60 * 60 * 1000;

  return NextResponse.json({
    ok: true,
    id: signal.id,
    token: { address: signal.token_address, symbol: signal.token_symbol },
    detectedAt: signal.detected_at,
    ageHours: Math.round((ageMs / H) * 10) / 10,
    score: signal.score,
    kind: signal.kind,
    buyerCount: signal.buyer_count,
    priceAtSignal: signal.price_at_signal,
    hasSnapshotCols,
    performance: {
      "1h": {
        pnl: hasSnapshotCols ? (signal.pnl_1h_pct ?? null) : null,
        price: hasSnapshotCols ? (signal.price_1h ?? null) : null,
        snapshotAt: hasSnapshotCols ? (signal.snapshot_1h_at ?? null) : null,
        available: hasSnapshotCols && signal.snapshot_1h_at != null,
        pending: ageMs < H
      },
      "6h": {
        pnl: hasSnapshotCols ? (signal.pnl_6h_pct ?? null) : null,
        price: hasSnapshotCols ? (signal.price_6h ?? null) : null,
        snapshotAt: hasSnapshotCols ? (signal.snapshot_6h_at ?? null) : null,
        available: hasSnapshotCols && signal.snapshot_6h_at != null,
        pending: ageMs < 6 * H
      },
      "24h": {
        pnl: hasSnapshotCols ? (signal.pnl_24h_pct ?? null) : null,
        price: hasSnapshotCols ? (signal.price_24h ?? null) : null,
        snapshotAt: hasSnapshotCols ? (signal.snapshot_24h_at ?? null) : null,
        available: hasSnapshotCols && signal.snapshot_24h_at != null,
        pending: ageMs < 24 * H
      },
      now: {
        pnl: livePnl,
        price: livePrice
      }
    },
    meta: signal.meta ?? null
  });
}
