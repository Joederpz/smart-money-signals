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
      // Backfill price_at_signal if it was never captured (token had no price at detection time)
      const priceAtSignal = s.price_at_signal ?? p.value;
      const pnl = priceAtSignal ? ((p.value - priceAtSignal) / priceAtSignal) * 100 : null;
      updates.push({
        id: s.id,
        price_now: p.value,
        pnl_pct: pnl,
        // Only write price_at_signal if it was missing
        ...(s.price_at_signal == null ? { price_at_signal: p.value } : {})
      });
    } catch {}
  }

  for (const u of updates) {
    const { price_at_signal, ...rest } = u;
    const update: any = { price_now: rest.price_now, pnl_pct: rest.pnl_pct };
    if (price_at_signal != null) update.price_at_signal = price_at_signal;
    await sb.from("signals").update(update).eq("id", u.id);
  }

  return NextResponse.json({ ok: true, refreshed: updates.length });
}
