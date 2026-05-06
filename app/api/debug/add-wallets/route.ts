/**
 * POST /api/debug/add-wallets
 * Manually add wallet addresses to the tracking set.
 * Bypasses Birdeye — useful when API is rate-limited or you have a curated list.
 *
 * Body: { addresses: string[], labels?: string[] }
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
  const addresses: string[] = Array.isArray(body.addresses) ? body.addresses : [];
  const labels: string[] = Array.isArray(body.labels) ? body.labels : [];

  if (!addresses.length) {
    return NextResponse.json({ error: "addresses[] required" }, { status: 400 });
  }

  // Basic Solana address validation (32-44 chars, base58)
  const valid = addresses.filter((a) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a));
  if (!valid.length) {
    return NextResponse.json({ error: "no valid Solana addresses" }, { status: 400 });
  }

  const sb = adminClient();

  const rows = valid.map((address, i) => ({
    address,
    label: labels[i] || null,
    pnl_30d_usd: 0,
    win_rate: 0,
    trades_30d: 0,
    rank: null,
    last_polled_at: null // queues for immediate polling
  }));

  const { data: inserted, error } = await sb
    .from("wallets")
    .upsert(rows, { onConflict: "address", ignoreDuplicates: true })
    .select("address");

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Get current total
  const { count } = await sb.from("wallets").select("*", { count: "exact", head: true });

  return NextResponse.json({
    ok: true,
    submitted: addresses.length,
    valid: valid.length,
    inserted: inserted?.length ?? 0,
    alreadyTracked: valid.length - (inserted?.length ?? 0),
    totalWallets: count
  });
}
