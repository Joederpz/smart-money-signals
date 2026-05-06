import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();

  // Raw signals with peak data
  const { data: signals } = await sb
    .from("signals")
    .select("id, token_symbol, token_address, detected_at, pnl_pct, pnl_1h_pct, pnl_6h_pct, pnl_24h_pct, peak_pct")
    .order("detected_at", { ascending: false })
    .limit(100);

  // What the home page would show (best peak per token dedup)
  const bestPeak = new Map<string, number>();
  for (const s of signals || []) {
    if (s.peak_pct != null) {
      const existing = bestPeak.get(s.token_address);
      if (existing == null || s.peak_pct > existing) {
        bestPeak.set(s.token_address, s.peak_pct);
      }
    }
  }

  const seen = new Set<string>();
  const homePageSignals = (signals || []).filter((s: any) => {
    if (seen.has(s.token_address)) return false;
    seen.add(s.token_address);
    const bp = bestPeak.get(s.token_address);
    if (bp != null && (s.peak_pct == null || bp > s.peak_pct)) {
      s.effective_peak = bp;
    } else {
      s.effective_peak = s.peak_pct;
    }
    return true;
  }).slice(0, 30).map((s: any) => ({
    id: s.id,
    sym: s.token_symbol,
    detected_at: s.detected_at,
    pnl_pct: s.pnl_pct,
    pnl_1h_pct: s.pnl_1h_pct,
    pnl_6h_pct: s.pnl_6h_pct,
    pnl_24h_pct: s.pnl_24h_pct,
    peak_pct_raw: s.peak_pct,
    effective_peak: s.effective_peak,
    badgeWouldShow: s.effective_peak != null && s.effective_peak > 5 && (s.pnl_pct == null || s.effective_peak > (s.pnl_pct ?? 0) + 10),
  }));

  const withBadge = homePageSignals.filter((s: any) => s.badgeWouldShow);
  const nullPeaks = homePageSignals.filter((s: any) => s.effective_peak == null);
  const negativePeaks = homePageSignals.filter((s: any) => s.effective_peak != null && s.effective_peak <= 5);

  return NextResponse.json({
    total_signals_in_db: (signals || []).length,
    home_page_signals: homePageSignals.length,
    with_badge: withBadge.length,
    null_peaks: nullPeaks.length,
    negative_or_low_peaks: negativePeaks.length,
    badge_signals: withBadge,
    all_home_signals: homePageSignals,
  });
}
