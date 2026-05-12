/**
 * GET /api/v1/backtest — Replays historical signals to show what an
 * equal-weight strategy would have returned.
 *
 * Public, edge-cached. Designed for the "does this actually work?" question
 * any sober trader will ask before subscribing.
 *
 * Query params:
 *   ?strategy=stealth|cluster|elite|graduation|all   (default all)
 *   ?days=N                                          (1-90, default 30)
 *   ?min_score=N                                     (0-100, default 0)
 *   ?stake_usd=N                                     (>0, default 100)
 *
 * Response:
 *   - aggregate hit rate, avg/median peak, drawdown stats
 *   - equal-weight simulated portfolio: per-signal $stake, total peak vs final
 *   - return distribution buckets
 *   - top + bottom 5 calls (transparency)
 *   - cohort breakdown by week and by kind
 */
import { NextRequest, NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const dynamic = "force-dynamic";

const STRATEGY_KINDS: Record<string, string[]> = {
  all: [], // empty = no filter
  cluster: ["buy"],            // legacy default kind for cluster
  elite: ["elite"],
  stealth: ["stealth"],
  graduation: ["graduation"],
  bleed: ["holder_bleed"]
};

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function quantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const idx = clamp(Math.floor(sorted.length * q), 0, sorted.length - 1);
  return sorted[idx];
}

export async function GET(req: NextRequest) {
  const sb = publicClient();
  if (!sb) return NextResponse.json({ ok: false, error: "db_unavailable" }, { status: 503 });

  const u = new URL(req.url);
  const strategy = (u.searchParams.get("strategy") || "all").toLowerCase();
  const days = clamp(parseInt(u.searchParams.get("days") || "30", 10) || 30, 1, 90);
  const minScore = clamp(parseInt(u.searchParams.get("min_score") || "0", 10) || 0, 0, 100);
  const stake = clamp(parseFloat(u.searchParams.get("stake_usd") || "100"), 1, 100000);

  if (!STRATEGY_KINDS[strategy]) {
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_strategy",
        accepted: Object.keys(STRATEGY_KINDS)
      },
      { status: 400 }
    );
  }

  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  let q = sb
    .from("signals")
    .select("id, kind, token_symbol, score, peak_pct, pnl_pct, detected_at")
    .gte("detected_at", since)
    .gte("score", minScore);

  const kinds = STRATEGY_KINDS[strategy];
  if (kinds.length > 0) q = q.in("kind", kinds);

  const { data, error } = await q;
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });

  const all = (data || []) as Array<{
    id: number;
    kind: string;
    token_symbol: string;
    score: number;
    peak_pct: number | null;
    pnl_pct: number | null;
    detected_at: string;
  }>;
  const tracked = all.filter((s) => s.peak_pct != null);

  // Distribution buckets
  const buckets = {
    over_100: 0,
    "50_to_100": 0,
    "10_to_50": 0,
    "0_to_10": 0,
    "neg_0_to_25": 0,
    "neg_25_to_50": 0,
    under_neg_50: 0
  };
  for (const s of tracked) {
    const p = s.peak_pct ?? 0;
    if (p > 100) buckets.over_100++;
    else if (p > 50) buckets["50_to_100"]++;
    else if (p > 10) buckets["10_to_50"]++;
    else if (p >= 0) buckets["0_to_10"]++;
    else if (p > -25) buckets["neg_0_to_25"]++;
    else if (p > -50) buckets["neg_25_to_50"]++;
    else buckets.under_neg_50++;
  }

  const wins = tracked.filter((s) => (s.peak_pct ?? 0) > 0);
  const sortedAsc = [...tracked].sort((a, b) => (a.peak_pct ?? 0) - (b.peak_pct ?? 0));
  const sortedDesc = [...tracked].sort((a, b) => (b.peak_pct ?? 0) - (a.peak_pct ?? 0));
  const peakValues = sortedAsc.map((s) => s.peak_pct ?? 0);
  const finalValues = tracked.map((s) => s.pnl_pct ?? 0).sort((a, b) => a - b);

  const avgPeak = peakValues.length > 0 ? peakValues.reduce((a, b) => a + b, 0) / peakValues.length : null;
  const avgFinal = finalValues.length > 0 ? finalValues.reduce((a, b) => a + b, 0) / finalValues.length : null;

  // Equal-weight portfolio simulation
  const portfolio_peak_pct = avgPeak;          // average peak == equal-weight peak gain
  const portfolio_final_pct = avgFinal;        // average current/final P&L
  const portfolio_cost_usd = tracked.length * stake;
  const portfolio_peak_usd = portfolio_cost_usd * (1 + (portfolio_peak_pct ?? 0) / 100);
  const portfolio_final_usd = portfolio_cost_usd * (1 + (portfolio_final_pct ?? 0) / 100);

  // Per-kind cohort
  const byKind: Record<string, { count: number; hits: number; avg_peak: number | null }> = {};
  for (const s of all) {
    const k = s.kind || "buy";
    if (!byKind[k]) byKind[k] = { count: 0, hits: 0, avg_peak: null };
    byKind[k].count++;
  }
  for (const k of Object.keys(byKind)) {
    const subset = tracked.filter((s) => (s.kind || "buy") === k);
    byKind[k].hits = subset.filter((s) => (s.peak_pct ?? 0) > 0).length;
    byKind[k].avg_peak =
      subset.length > 0
        ? Math.round((subset.reduce((a, b) => a + (b.peak_pct ?? 0), 0) / subset.length) * 10) / 10
        : null;
  }

  // Per-week cohort (ISO week buckets)
  const weekBuckets: Record<string, { count: number; hits: number; avg_peak: number | null }> = {};
  for (const s of all) {
    const d = new Date(s.detected_at);
    // Group by Monday of that week (UTC) — yyyy-mm-dd
    const dayOfWeek = d.getUTCDay();
    const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(d);
    monday.setUTCDate(d.getUTCDate() + mondayOffset);
    const key = monday.toISOString().slice(0, 10);
    if (!weekBuckets[key]) weekBuckets[key] = { count: 0, hits: 0, avg_peak: null };
    weekBuckets[key].count++;
  }
  for (const k of Object.keys(weekBuckets)) {
    const subset = tracked.filter((s) => {
      const d = new Date(s.detected_at);
      const dow = d.getUTCDay();
      const mo = dow === 0 ? -6 : 1 - dow;
      const m = new Date(d);
      m.setUTCDate(d.getUTCDate() + mo);
      return m.toISOString().slice(0, 10) === k;
    });
    weekBuckets[k].hits = subset.filter((s) => (s.peak_pct ?? 0) > 0).length;
    weekBuckets[k].avg_peak =
      subset.length > 0
        ? Math.round((subset.reduce((a, b) => a + (b.peak_pct ?? 0), 0) / subset.length) * 10) / 10
        : null;
  }

  const top5 = sortedDesc.slice(0, 5).map((s) => ({
    id: s.id,
    symbol: s.token_symbol,
    kind: s.kind,
    score: Math.round(s.score * 10) / 10,
    peak_pct: Math.round((s.peak_pct ?? 0) * 10) / 10,
    detected_at: s.detected_at
  }));

  const bottom5 = sortedAsc.slice(0, 5).map((s) => ({
    id: s.id,
    symbol: s.token_symbol,
    kind: s.kind,
    score: Math.round(s.score * 10) / 10,
    peak_pct: Math.round((s.peak_pct ?? 0) * 10) / 10,
    detected_at: s.detected_at
  }));

  return NextResponse.json(
    {
      ok: true,
      strategy,
      period_days: days,
      min_score: minScore,
      stake_usd: stake,
      total_signals: all.length,
      tracked_signals: tracked.length,
      hit_rate_pct: tracked.length > 0 ? Math.round((wins.length / tracked.length) * 100) : null,
      peak_pct: {
        avg: avgPeak != null ? Math.round(avgPeak * 10) / 10 : null,
        median: quantile(peakValues, 0.5),
        p25: quantile(peakValues, 0.25),
        p75: quantile(peakValues, 0.75),
        p95: quantile(peakValues, 0.95),
        min: peakValues[0] ?? null,
        max: peakValues[peakValues.length - 1] ?? null
      },
      portfolio: {
        equal_weight_stake_usd: stake,
        invested_total_usd: Math.round(portfolio_cost_usd),
        peak_value_usd: Math.round(portfolio_peak_usd),
        final_value_usd: Math.round(portfolio_final_usd),
        peak_pct: portfolio_peak_pct != null ? Math.round(portfolio_peak_pct * 10) / 10 : null,
        final_pct: portfolio_final_pct != null ? Math.round(portfolio_final_pct * 10) / 10 : null
      },
      distribution: buckets,
      by_kind: byKind,
      by_week: weekBuckets,
      top_calls: top5,
      worst_calls: bottom5,
      meta: {
        generated_at: new Date().toISOString(),
        note:
          "Equal-weight simulation: each signal opens a $stake_usd position at detection price. " +
          "Peak = best mark-to-market; Final = latest tracked PnL. Not a backtest of an executable strategy — slippage, fees, and exit timing are not modeled.",
        accepted_strategies: Object.keys(STRATEGY_KINDS)
      }
    },
    {
      headers: {
        "Cache-Control": "public, s-maxage=120, stale-while-revalidate=600",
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
