/**
 * POST /api/debug/cull-wallets
 * Removes wallets that are dormant or unproductive.
 *
 * A wallet is "cold" if:
 *   - 0 trades in last 7 days, AND
 *   - pnl_30d < $5k (so we're not just holding a quiet whale)
 *
 * Body: { dryRun?: boolean }  default true
 *
 * Protected by DEBUG_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!debugOk) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const dryRun = body.dryRun !== false; // default true — must explicitly pass false to actually delete

  const sb = adminClient();
  const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const { data: wallets } = await sb.from("wallets").select("address, pnl_30d_usd, win_rate, trades_30d, rank");
  if (!wallets) return NextResponse.json({ error: "no wallets" });

  const audited = await Promise.all(
    wallets.map(async (w: any) => {
      const { count: trades7d } = await sb
        .from("trades")
        .select("*", { count: "exact", head: true })
        .eq("wallet", w.address)
        .gte("block_time", since7d);
      return { ...w, trades_7d: trades7d || 0 };
    })
  );

  // Cull rules:
  // 1. Cold: 0 trades in 7d AND pnl < $5k (existing dormant logic)
  // 2. Ghost: NULL pnl_30d_usd AND NULL rank (never enriched, no proof of alpha)
  const isCold = (w: any) => w.trades_7d === 0 && (w.pnl_30d_usd || 0) < 5000;
  const isGhost = (w: any) => w.pnl_30d_usd == null && w.rank == null;
  const cold = audited.filter((w) => isCold(w) || isGhost(w));
  const keep = audited.filter((w) => !(isCold(w) || isGhost(w)));

  if (dryRun) {
    return NextResponse.json({
      ok: true,
      dryRun: true,
      message: "No deletions performed. Pass {\"dryRun\":false} to actually cull.",
      wouldDelete: cold.length,
      wouldKeep: keep.length,
      coldSample: cold.slice(0, 10).map((w) => ({ address: w.address, pnl: w.pnl_30d_usd, trades_7d: w.trades_7d })),
      hotSample: keep.slice(0, 10).map((w) => ({ address: w.address, pnl: w.pnl_30d_usd, trades_7d: w.trades_7d }))
    });
  }

  // Actual deletion. Delete trades first (FK), then wallets
  const coldAddrs = cold.map((w) => w.address);
  if (!coldAddrs.length) {
    return NextResponse.json({ ok: true, deleted: 0, message: "Nothing to cull" });
  }

  // Delete trades (FK cascade should handle this but be explicit)
  const { error: tradeErr } = await sb.from("trades").delete().in("wallet", coldAddrs);
  if (tradeErr) {
    return NextResponse.json({ error: `trade delete: ${tradeErr.message}` }, { status: 500 });
  }

  const { data: deleted, error: walletErr } = await sb
    .from("wallets")
    .delete()
    .in("address", coldAddrs)
    .select("address");

  if (walletErr) {
    return NextResponse.json({ error: `wallet delete: ${walletErr.message}` }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    dryRun: false,
    deleted: deleted?.length ?? coldAddrs.length,
    kept: keep.length,
    sample: cold.slice(0, 5).map((w) => w.address)
  });
}
