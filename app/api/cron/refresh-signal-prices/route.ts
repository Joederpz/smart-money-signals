/**
 * Cron: refresh price + PnL on the last 50 signals so the dashboard
 * shows live "X% since signal" receipts.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { tokenPrice } from "@/lib/birdeye";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: signals } = await sb
    .from("signals")
    .select("id, token_address, price_at_signal")
    .gte("detected_at", since)
    .order("detected_at", { ascending: false })
    .limit(50);

  const updates: any[] = [];
  for (const s of signals || []) {
    try {
      const p = await tokenPrice(s.token_address);
      const pnl = s.price_at_signal ? ((p.value - s.price_at_signal) / s.price_at_signal) * 100 : null;
      updates.push({ id: s.id, price_now: p.value, pnl_pct: pnl });
    } catch {}
  }

  for (const u of updates) {
    await sb.from("signals").update({ price_now: u.price_now, pnl_pct: u.pnl_pct }).eq("id", u.id);
  }

  return NextResponse.json({ ok: true, refreshed: updates.length });
}
