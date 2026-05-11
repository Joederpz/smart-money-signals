/**
 * GET /api/signals/stats
 * Returns aggregate signal performance statistics.
 *
 * Defaults to peak-based, quality-filtered (score >= 30) buy signals.
 * Query params:
 *   ?days=N        — lookback (default 30, max 90)
 *   ?minScore=N    — minimum score filter (default 30; pass 0 for all)
 */
import { NextRequest, NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const days = Math.min(parseInt(searchParams.get("days") || "30"), 90);
  const minScore = parseInt(searchParams.get("minScore") || "30");

  const sb = publicClient();
  if (!sb) return NextResponse.json({ error: "DB not configured" }, { status: 503 });

  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  let signals: any[] | null = null;
  const { data: fullData, error: fullError } = await sb
    .from("signals")
    .select("score, pnl_pct, pnl_1h_pct, pnl_6h_pct, pnl_24h_pct, peak_pct, buyer_count, kind, token_symbol")
    .gte("detected_at", since);

  if (fullError) {
    const { data: basicData } = await sb
      .from("signals")
      .select("score, pnl_pct, buyer_count, kind, token_symbol")
      .gte("detected_at", since);
    signals = basicData;
  } else {
    signals = fullData;
  }

  const all = signals || [];
  const buys = all.filter((s: any) => s.kind === "buy" || !s.kind);
  const quality = buys.filter((s: any) => (s.score || 0) >= minScore);

  // Peak-based stats: prefer peak_pct, fall back to pnl_pct
  function peakStats(arr: any[]) {
    const peakVals = arr
      .map((s: any) => s.peak_pct ?? s.pnl_pct)
      .filter((v: any) => v != null) as number[];
    if (!peakVals.length) return null;
    const sum = peakVals.reduce((a, b) => a + b, 0);
    const wins = peakVals.filter((v) => v > 0).length;
    const sorted = [...peakVals].sort((a, b) => a - b);
    return {
      count: peakVals.length,
      avg: Math.round((sum / peakVals.length) * 10) / 10,
      median: Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10,
      hitRate: Math.round((wins / peakVals.length) * 100),
      best: Math.round(sorted[sorted.length - 1] * 10) / 10,
      worst: Math.round(sorted[0] * 10) / 10
    };
  }

  function stats(arr: any[], field: string) {
    const vals = arr.map((s: any) => s[field] as number).filter((v) => v != null);
    if (!vals.length) return null;
    const sum = vals.reduce((a, b) => a + b, 0);
    const wins = vals.filter((v) => v > 0).length;
    const sorted = [...vals].sort((a, b) => a - b);
    return {
      count: vals.length,
      avg: Math.round((sum / vals.length) * 10) / 10,
      median: Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10,
      hitRate: Math.round((wins / vals.length) * 100),
      best: Math.round(sorted[sorted.length - 1] * 10) / 10,
      worst: Math.round(sorted[0] * 10) / 10
    };
  }

  const peakVals = quality.map((s: any) => s.peak_pct ?? s.pnl_pct).filter((v: any) => v != null) as number[];
  const tpThresholds = [10, 20, 30, 50, 75, 100];
  const takeProfitTable = tpThresholds.map((tp) => ({
    threshold: tp,
    pctReached: peakVals.length ? Math.round((peakVals.filter((v) => v >= tp).length / peakVals.length) * 100) : 0,
    n: peakVals.filter((v) => v >= tp).length
  }));

  const bestSig = quality.reduce((best: any, s: any) => {
    const p = s.peak_pct ?? s.pnl_pct ?? -Infinity;
    const bp = best ? (best.peak_pct ?? best.pnl_pct ?? -Infinity) : -Infinity;
    return p > bp ? s : best;
  }, null);

  return NextResponse.json({
    ok: true,
    period: `${days}d`,
    filter: { minScore, kind: "buy" },
    total: all.length,
    qualifiedCount: quality.length,
    byKind: {
      buy: buys.length,
      sell: all.filter((s: any) => s.kind === "sell").length,
      stealth: all.filter((s: any) => s.kind === "stealth").length,
      graduation: all.filter((s: any) => s.kind === "graduation").length,
      bleed: all.filter((s: any) => s.kind === "bleed").length
    },
    peakPerformance: peakStats(quality),
    bestCall: bestSig
      ? {
          symbol: bestSig.token_symbol,
          peakPct: Math.round((bestSig.peak_pct ?? bestSig.pnl_pct ?? 0) * 10) / 10,
          score: bestSig.score
        }
      : null,
    takeProfitTable,
    performance: {
      "1h": stats(quality.filter((s: any) => s.pnl_1h_pct != null), "pnl_1h_pct"),
      peak: peakStats(quality)
    },
    // byScoreTier intentionally omitted until we have ≥50 buy signals;
    // current sample sizes are too sparse for tier comparisons to be meaningful.
    avgBuyers: quality.length
      ? Math.round((quality.reduce((a: number, s: any) => a + (s.buyer_count || 0), 0) / quality.length) * 10) / 10
      : 0
  });
}
