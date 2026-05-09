/**
 * One-shot backfill: fill DexScreener data into existing stealth signals
 * whose meta.liquidity / meta.marketCap is null. Fixes the home-page card
 * display showing '—' on signals that were persisted before the DexScreener
 * fallback shipped.
 *
 * Auth: Bearer DEBUG_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { dexScreenerStats } from "@/lib/dexscreener";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!process.env.DEBUG_KEY || auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(req.url);
  const dryRun = url.searchParams.get("dryRun") === "1";
  const limit = parseInt(url.searchParams.get("limit") || "60");

  const sb = adminClient();
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: stealths } = await sb
    .from("signals")
    .select("id, token_address, token_symbol, meta")
    .eq("kind", "stealth")
    .gte("detected_at", since)
    .order("detected_at", { ascending: false })
    .limit(limit);

  if (!stealths) return NextResponse.json({ ok: true, updated: 0 });

  const candidates = stealths.filter(
    (s: any) => s.meta?.liquidity == null || s.meta?.marketCap == null
  );

  const updates: Array<{
    id: number;
    symbol: string | null;
    addr: string;
    before: { liquidity: number | null; marketCap: number | null };
    after: { liquidity: number | null; marketCap: number | null };
  }> = [];

  for (let i = 0; i < candidates.length; i++) {
    const s: any = candidates[i];
    if (i > 0) await sleep(200);
    const dex = await dexScreenerStats(s.token_address);
    if (!dex || (dex.liquidity == null && dex.marketCap == null)) continue;

    const before = { liquidity: s.meta?.liquidity ?? null, marketCap: s.meta?.marketCap ?? null };
    const newMeta = {
      ...(s.meta || {}),
      liquidity: s.meta?.liquidity ?? dex.liquidity,
      marketCap: s.meta?.marketCap ?? dex.marketCap,
      v24hUSD: s.meta?.v24hUSD ?? dex.v24hUSD,
      price: s.meta?.price ?? dex.priceUsd,
      priceChange24h: s.meta?.priceChange24h ?? dex.priceChange24hPercent
    };
    const after = { liquidity: newMeta.liquidity, marketCap: newMeta.marketCap };

    if (after.liquidity === before.liquidity && after.marketCap === before.marketCap) continue;

    updates.push({ id: s.id, symbol: s.token_symbol, addr: s.token_address.slice(0, 12), before, after });

    if (!dryRun) {
      await sb.from("signals").update({ meta: newMeta }).eq("id", s.id);
    }
  }

  return NextResponse.json({
    ok: true,
    dryRun,
    candidates: candidates.length,
    updated: updates.length,
    sample: updates.slice(0, 10)
  });
}
