import { NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const revalidate = 10;

export async function GET() {
  const sb = publicClient();
  if (!sb) return NextResponse.json({ items: [] });
  const { data } = await sb
    .from("trades")
    .select("wallet, side, token_address, token_symbol, volume_usd, block_time, wallets!inner(label, rank)")
    .gte("volume_usd", 50)
    .order("block_time", { ascending: false })
    .limit(40);

  const items =
    data?.map((t: any) => ({
      wallet: t.wallet,
      wallet_label: t.wallets?.label || null,
      wallet_rank: t.wallets?.rank || null,
      side: t.side,
      token_address: t.token_address,
      token_symbol: t.token_symbol,
      volume_usd: t.volume_usd,
      block_time: t.block_time
    })) || [];

  return NextResponse.json({ items });
}
