/**
 * One-shot endpoint to auto-post the cross-validation showcase tweet.
 * Pulls the live counts from the cross-validation endpoint, formats a
 * "stealth predicted, tracked wallets confirmed" tweet, posts it via
 * xPost, and persists a row in the posts table so the daily-cap accounting
 * stays correct.
 *
 * Auth: Bearer DEBUG_KEY.
 *
 * Query params:
 *   dryRun=1  — return the formatted text without posting
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { xPost } from "@/lib/xpost";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!process.env.DEBUG_KEY || auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const dryRun = new URL(req.url).searchParams.get("dryRun") === "1";

  const sb = adminClient();
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await sb
    .from("signals")
    .select("id, kind, token_address, token_symbol, detected_at, score, buyer_count, meta")
    .gte("detected_at", since)
    .order("detected_at", { ascending: true });
  if (!data) return NextResponse.json({ error: "no signals" }, { status: 500 });

  const byToken: Record<string, any[]> = {};
  for (const s of data as any[]) {
    if (!s.token_address) continue;
    (byToken[s.token_address] = byToken[s.token_address] || []).push(s);
  }

  type Pair = {
    symbol: string | null;
    stealth_id: number;
    cluster_id: number;
    leadMin: number;
    growth: number | null;
    buyers: number;
  };
  const stealthToCluster: Pair[] = [];
  const clusterToStealth: Pair[] = [];

  for (const sigs of Object.values(byToken)) {
    const stealthSigs = sigs.filter((s: any) => s.kind === "stealth");
    const clusterSigs = sigs.filter((s: any) => s.kind === "buy");
    if (!stealthSigs.length || !clusterSigs.length) continue;
    const earliestStealth = stealthSigs[0];
    for (const c of clusterSigs) {
      if (c.detected_at > earliestStealth.detected_at) {
        const lead = (new Date(c.detected_at).getTime() - new Date(earliestStealth.detected_at).getTime()) / 60000;
        stealthToCluster.push({
          symbol: earliestStealth.token_symbol,
          stealth_id: earliestStealth.id,
          cluster_id: c.id,
          leadMin: lead,
          growth: earliestStealth.meta?.stealthGrowthPct ?? null,
          buyers: c.buyer_count || 0
        });
        break;
      }
    }
    const earliestCluster = clusterSigs[0];
    for (const s of stealthSigs) {
      if (s.detected_at > earliestCluster.detected_at) {
        const lead = (new Date(s.detected_at).getTime() - new Date(earliestCluster.detected_at).getTime()) / 60000;
        clusterToStealth.push({
          symbol: s.token_symbol,
          stealth_id: s.id,
          cluster_id: earliestCluster.id,
          leadMin: lead,
          growth: s.meta?.stealthGrowthPct ?? null,
          buyers: earliestCluster.buyer_count || 0
        });
        break;
      }
    }
  }

  // Sort by best lead time + most growth — pick the 2 strongest stealth_first
  stealthToCluster.sort((a, b) => (b.growth || 0) - (a.growth || 0));
  const topPairs = stealthToCluster.slice(0, 2);

  if (!topPairs.length) {
    return NextResponse.json({
      error: "no stealth→cluster pairs in 7d window",
      stc_count: 0,
      cts_count: clusterToStealth.length
    }, { status: 404 });
  }

  // Compose tweet
  const lines: string[] = [];
  lines.push("Cross-validation just lit up on Smart Money Signals 🦅");
  lines.push("");
  lines.push("Stealth predicted what tracked wallets confirmed minutes later:");
  lines.push("");
  for (const p of topPairs) {
    const growthStr = p.growth != null ? `+${Math.round(p.growth)}% holders` : "holder growth";
    lines.push(`→ $${p.symbol}: stealth flagged ${growthStr}, ${p.buyers} wallets confirmed ${Math.round(p.leadMin)} min later`);
  }
  lines.push("");
  lines.push(`Total cross-validation pairs in 7d: ${stealthToCluster.length} predictive + ${clusterToStealth.length} confirming`);
  lines.push("");
  lines.push("Holder-data leads trader-data.");
  lines.push("Built on @birdeye_so Token Holder Chart API.");
  lines.push("");
  lines.push("→ smart-money-sol.vercel.app");
  lines.push("");
  lines.push("#BirdeyeBuildInPublic");

  const text = lines.join("\n");

  if (dryRun) {
    return NextResponse.json({
      ok: true,
      dryRun: true,
      stc_count: stealthToCluster.length,
      cts_count: clusterToStealth.length,
      tweet: text,
      char_count: text.length
    });
  }

  const xRes = await xPost(text);
  if (xRes.ok && xRes.id) {
    // Tag the most-recent stealth signal as the carrier so daily-cap accounting works
    await sb.from("posts").insert({
      signal_id: topPairs[0].stealth_id,
      channel: "x",
      external_id: xRes.id
    });
  }

  return NextResponse.json({
    ok: xRes.ok,
    tweet_id: xRes.id,
    error: xRes.error,
    skipped: xRes.skipped,
    text,
    pairs_used: topPairs
  });
}
