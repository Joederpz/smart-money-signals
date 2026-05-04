/**
 * On-demand AI commentary for a specific signal. Cached by ID.
 */
import { NextRequest, NextResponse } from "next/server";
import { publicClient, adminClient, isConfigured } from "@/lib/db";
import { generateCommentary } from "@/lib/commentary";

export const revalidate = 600;

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isConfigured()) return NextResponse.json({ commentary: null });
  const { id: idStr } = await params;
  const id = parseInt(idStr);
  if (!id) return NextResponse.json({ error: "bad id" }, { status: 400 });

  const sb = publicClient()!;
  const { data: s } = await sb.from("signals").select("*").eq("id", id).single();
  if (!s) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Use cached commentary in meta if present
  const cached = (s.meta as any)?.commentary;
  if (cached) return NextResponse.json({ commentary: cached, cached: true });

  const text = await generateCommentary({
    symbol: s.token_symbol || s.token_address.slice(0, 6),
    buyer_count: s.buyer_count,
    combined_volume_usd: s.combined_volume_usd,
    score: s.score,
    liquidity: (s.meta as any)?.liquidity,
    marketCap: (s.meta as any)?.marketCap,
    topHolderPct: (s.meta as any)?.topHolderPct,
    v24hUSD: (s.meta as any)?.v24hUSD,
    buyer_ranks: (s.meta as any)?.buyerRanks,
    pnl_pct: s.pnl_pct
  });

  // Persist to meta so we don't regenerate
  try {
    const admin = adminClient();
    await admin
      .from("signals")
      .update({ meta: { ...(s.meta as any), commentary: text } })
      .eq("id", id);
  } catch {}

  return NextResponse.json({ commentary: text, cached: false });
}
