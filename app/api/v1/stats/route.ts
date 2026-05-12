/**
 * GET /api/v1/stats — Public aggregate performance stats.
 *
 * Mirrors /api/signals/stats but with a stable public contract for v1.
 * No rate limit (shorter cache, less likely to be abused).
 *
 * Query params:
 *   ?days=N    — lookback (1-90, default 7)
 */
import { NextRequest, NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sb = publicClient();
  if (!sb) return NextResponse.json({ ok: false, error: "db_unavailable" }, { status: 503 });

  const days = Math.min(Math.max(parseInt(new URL(req.url).searchParams.get("days") || "7"), 1), 90);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  const { data } = await sb
    .from("signals")
    .select("kind, score, peak_pct, pnl_pct, token_symbol, detected_at")
    .gte("detected_at", since);

  const all = data || [];
  const tracked = all.filter((s: any) => s.peak_pct != null);
  const wins = tracked.filter((s: any) => s.peak_pct > 0);

  const byKind: Record<string, number> = {};
  for (const s of all) byKind[s.kind || "buy"] = (byKind[s.kind || "buy"] || 0) + 1;

  const sorted = [...tracked].sort((a: any, b: any) => (b.peak_pct ?? 0) - (a.peak_pct ?? 0));
  const top10 = sorted.slice(0, 10).map((s: any) => ({
    symbol: s.token_symbol,
    kind: s.kind,
    score: Math.round(s.score * 10) / 10,
    peak_pct: Math.round(s.peak_pct * 10) / 10,
    detected_at: s.detected_at
  }));

  const avg = tracked.length > 0
    ? tracked.reduce((s: number, sig: any) => s + sig.peak_pct, 0) / tracked.length
    : null;
  const median = tracked.length > 0
    ? sorted[Math.floor(tracked.length / 2)].peak_pct
    : null;

  return NextResponse.json(
    {
      ok: true,
      period_days: days,
      total_signals: all.length,
      by_kind: byKind,
      tracking: {
        with_peak_data: tracked.length,
        win_count: wins.length,
        hit_rate_pct: tracked.length > 0 ? Math.round((wins.length / tracked.length) * 100) : null,
        avg_peak_pct: avg != null ? Math.round(avg * 10) / 10 : null,
        median_peak_pct: median != null ? Math.round(median * 10) / 10 : null
      },
      best_call: top10[0] || null,
      top_calls: top10
    },
    {
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET",
        "Access-Control-Allow-Headers": "Content-Type"
      }
    }
  );
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    }
  });
}
