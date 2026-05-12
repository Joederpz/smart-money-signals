/**
 * Cron: fetch Birdeye trending tokens and cache in Supabase.
 * Runs every 15 min. Trending page reads from cache — no more
 * Birdeye calls on every page render.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { trendingTokens } from "@/lib/birdeye";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    const raw = await trendingTokens(20, 0);
    const tokens: any[] = (raw as any).items ?? (raw as any).tokens ?? [];

    if (!tokens.length) {
      return NextResponse.json({ ok: false, reason: "Birdeye returned 0 tokens" });
    }

    const sb = adminClient();
    const { error } = await sb.from("api_cache").upsert({
      key: "trending_tokens",
      value: { tokens, fetchedAt: new Date().toISOString() },
      updated_at: new Date().toISOString()
    }, { onConflict: "key" });

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ ok: true, cached: tokens.length });
  } catch (e: any) {
    // Soft-fail on Birdeye CU exhaustion. /trending page falls back to
    // whatever's in api_cache from the last successful fetch — never empty
    // because we don't overwrite cache on failure.
    const isCuExhausted = String(e?.message || "").includes("Compute units usage limit exceeded");
    if (isCuExhausted) {
      return NextResponse.json({
        ok: true,
        skipped: true,
        reason: "birdeye_cu_exhausted",
        note: "Non-blocking: /trending page uses last-good cache until CU resets."
      });
    }
    return NextResponse.json({ ok: false, error: e?.message }, { status: 500 });
  }
}
