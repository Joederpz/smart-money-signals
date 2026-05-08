/**
 * On-demand AI commentary for a specific signal. Cached by ID.
 */
import { NextRequest, NextResponse } from "next/server";
import { publicClient, adminClient, isConfigured } from "@/lib/db";
import { generateCommentaryDetailed } from "@/lib/commentary";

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
  const cachedProvider = (s.meta as any)?.commentaryProvider;
  if (cached) return NextResponse.json({ commentary: cached, provider: cachedProvider || "Grok", cached: true });

  const { text, provider } = await generateCommentaryDetailed({
    symbol: s.token_symbol || s.token_address.slice(0, 6),
    buyer_count: s.buyer_count,
    combined_volume_usd: s.combined_volume_usd,
    score: s.score,
    liquidity: (s.meta as any)?.liquidity,
    marketCap: (s.meta as any)?.marketCap,
    topHolderPct: (s.meta as any)?.topHolderPct,
    v24hUSD: (s.meta as any)?.v24hUSD,
    buyer_ranks: (s.meta as any)?.buyerRanks,
    pnl_pct: s.pnl_pct,
    kind: s.kind,
    holderCount: (s.meta as any)?.holderCount,
    holderDelta24h: (s.meta as any)?.holderDelta24h,
    holderDeltaPct24h: (s.meta as any)?.holderDeltaPct24h,
    stealthGrowthPct: (s.meta as any)?.stealthGrowthPct,
    stealthOldHolders: (s.meta as any)?.stealthOldHolders,
    stealthCurrentHolders: (s.meta as any)?.stealthCurrentHolders
  });

  // Persist to meta so we don't regenerate
  try {
    const admin = adminClient();
    await admin
      .from("signals")
      .update({ meta: { ...(s.meta as any), commentary: text, commentaryProvider: provider } })
      .eq("id", id);
  } catch {}

  return NextResponse.json({ commentary: text, provider, cached: false });
}
