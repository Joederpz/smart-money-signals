import { NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const revalidate = 60;

export async function GET() {
  const sb = publicClient();
  if (!sb) return NextResponse.json({ wallets: [], error: "db not configured" });
  const { data, error } = await sb
    .from("wallets")
    .select("address, label, pnl_30d_usd, win_rate, trades_30d, rank")
    .order("rank", { ascending: true })
    .limit(200);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ wallets: data });
}
