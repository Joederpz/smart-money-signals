/**
 * POST /api/debug/cull-bad-signals
 *
 * Removes signals from the DB where the token has fundamentally bad data:
 * - Liquidity < $1,000 (rugged/never-launched)
 * - OR Market cap < $1,000
 *
 * These slipped past quality gates during the Birdeye CU exhaustion window
 * (when meta lookups returned null and quality checks were bypassed).
 *
 * Body: { dryRun?: boolean }  default true.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!debugOk) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const dryRun = body.dryRun !== false;

  const sb = adminClient();
  const { data: signals } = await sb
    .from("signals")
    .select("id, token_symbol, token_name, token_address, meta")
    .order("id", { ascending: false });

  if (!signals) return NextResponse.json({ error: "no signals" });

  const bad = signals.filter((s: any) => {
    const liq = s.meta?.liquidity;
    const mcap = s.meta?.marketCap;
    if (liq == null || liq < 1000) return true; // null or dust liq
    if (mcap == null || mcap < 1000) return true; // null or dust mcap
    // Address-slice fallback (e.g. symbol="2tXp" for address starting with "2tXp...")
    const addr: string = s.token_address || "";
    const sym: string = s.token_symbol || "";
    if (sym && addr.toLowerCase().startsWith(sym.toLowerCase()) && sym.length <= 8) return true;
    return false;
  });

  const sample = bad.slice(0, 10).map((s: any) => ({
    id: s.id,
    sym: s.token_symbol,
    name: s.token_name?.slice(0, 30),
    liq: Math.round(s.meta?.liquidity || 0),
    mcap: Math.round(s.meta?.marketCap || 0)
  }));

  if (dryRun) {
    return NextResponse.json({
      ok: true,
      dryRun: true,
      total: signals.length,
      wouldDelete: bad.length,
      wouldKeep: signals.length - bad.length,
      sample
    });
  }

  const ids = bad.map((s: any) => s.id);
  if (!ids.length) return NextResponse.json({ ok: true, deleted: 0 });

  const { error } = await sb.from("signals").delete().in("id", ids);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    ok: true,
    deleted: ids.length,
    sample
  });
}
