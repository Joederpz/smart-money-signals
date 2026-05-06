/**
 * GET /api/signals/stats
 * Returns aggregate signal performance statistics.
 * Great for embedding in dashboards or third-party integrations.
 */
import { NextRequest, NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const days = Math.min(parseInt(searchParams.get("days") || "30"), 90);

  const sb = publicClient();
  if (!sb) return NextResponse.json({ error: "DB not configured" }, { status: 503 });

  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  // Try with snapshot columns first, fall back to basic if not migrated yet
  let signals: any[] | null = null;
  const { data: fullData, error: fullError } = await sb
    .from("signals")
    .select("score, pnl_pct, pnl_1h_pct, pnl_6h_pct, pnl_24h_pct, buyer_count, kind")
    .gte("detected_at", since);

  if (fullError) {
    // Columns might not exist yet — fall back to basic columns
    const { data: basicData } = await sb
      .from("signals")
      .select("score, pnl_pct, buyer_count, kind")
      .gte("detected_at", since);
    signals = basicData;
  } else {
    signals = fullData;
  }

  const all = signals || [];
  const tracked = all.filter((s: any) => s.pnl_pct != null);
  const with1h = all.filter((s: any) => s.pnl_1h_pct != null);
  const with6h = all.filter((s: any) => s.pnl_6h_pct != null);
  const with24h = all.filter((s: any) => s.pnl_24h_pct != null);

  function stats(arr: any[], field: string) {
    if (!arr.length) return null;
    const vals = arr.map((s: any) => s[field] as number);
    const sum = vals.reduce((a, b) => a + b, 0);
    const wins = vals.filter(v => v > 0).length;
    const sorted = [...vals].sort((a, b) => a - b);
    return {
      count: arr.length,
      avg: sum / arr.length,
      median: sorted[Math.floor(sorted.length / 2)],
      hitRate: Math.round((wins / arr.length) * 100),
      best: sorted[sorted.length - 1],
      worst: sorted[0]
    };
  }

  return NextResponse.json({
    ok: true,
    period: `${days}d`,
    total: all.length,
    byKind: {
      buy: all.filter((s: any) => s.kind === "buy" || !s.kind).length,
      sell: all.filter((s: any) => s.kind === "sell").length
    },
    performance: {
      "1h": stats(with1h, "pnl_1h_pct"),
      "6h": stats(with6h, "pnl_6h_pct"),
      "24h": stats(with24h, "pnl_24h_pct"),
      now: stats(tracked, "pnl_pct")
    },
    avgBuyers: all.length ? Math.round(all.reduce((a: number, s: any) => a + (s.buyer_count || 0), 0) / all.length * 10) / 10 : 0,
    scoreDistribution: {
      "70+": all.filter((s: any) => s.score >= 70).length,
      "50-69": all.filter((s: any) => s.score >= 50 && s.score < 70).length,
      "30-49": all.filter((s: any) => s.score >= 30 && s.score < 50).length,
      "<30": all.filter((s: any) => s.score < 30).length
    }
  });
}
