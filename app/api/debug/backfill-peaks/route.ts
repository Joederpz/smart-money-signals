/**
 * One-time backfill: compute peak_pct for all existing signals from their
 * stored pnl snapshots (1h, 6h, 24h, current). Also tries to add the column
 * if it doesn't exist yet.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();

  // Fetch all signals with their pnl snapshots
  const { data: signals, error } = await sb
    .from("signals")
    .select("id, pnl_pct, pnl_1h_pct, pnl_6h_pct, pnl_24h_pct, peak_pct")
    .order("detected_at", { ascending: false })
    .limit(500);

  if (error) {
    // peak_pct column probably doesn't exist yet — return instructions
    return NextResponse.json({
      error: "Column peak_pct may not exist yet. Run this SQL in Supabase first:\nALTER TABLE signals ADD COLUMN IF NOT EXISTS peak_pct double precision;",
      detail: error.message
    }, { status: 500 });
  }

  let updated = 0;
  let skipped = 0;

  for (const s of signals || []) {
    // Compute peak from all available pnl snapshots
    const candidates = [s.pnl_1h_pct, s.pnl_6h_pct, s.pnl_24h_pct, s.pnl_pct].filter(
      (v): v is number => v != null
    );
    const peak = candidates.length > 0 ? Math.max(...candidates) : null;

    // Only update if we computed a valid peak and it's better than stored
    if (peak == null || (s.peak_pct != null && s.peak_pct >= peak)) {
      skipped++;
      continue;
    }

    const { error: updateErr } = await sb
      .from("signals")
      .update({ peak_pct: peak })
      .eq("id", s.id);

    if (!updateErr) updated++;
  }

  return NextResponse.json({
    ok: true,
    scanned: (signals || []).length,
    updated,
    skipped,
    note: "peak_pct = max(pnl_1h, pnl_6h, pnl_24h, pnl_now) per signal"
  });
}
