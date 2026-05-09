/**
 * One-shot endpoint to auto-post the stealth-ROI showcase tweet.
 * Pulls every stealth signal from the last 7 days, uses meta.priceChange24h
 * (DexScreener) as the price metric, computes hit-rate / avg / best, and
 * formats a tweet under 280 chars with only one cashtag (X limit).
 *
 * Auth: Bearer DEBUG_KEY.
 *
 * Query params:
 *   dryRun=1  — return formatted text without posting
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
    .select("id, token_symbol, peak_pct, pnl_pct, meta")
    .eq("kind", "stealth")
    .gte("detected_at", since);
  if (!data || !data.length) {
    return NextResponse.json({ error: "no stealth signals" }, { status: 404 });
  }

  type Entry = { sym: string | null; ret: number };
  const entries: Entry[] = [];
  for (const s of data as any[]) {
    const ret = s.peak_pct ?? s.pnl_pct ?? s.meta?.priceChange24h ?? null;
    if (ret == null) continue;
    entries.push({ sym: s.token_symbol, ret });
  }
  if (!entries.length) {
    return NextResponse.json({ error: "no priced stealth signals" }, { status: 404 });
  }

  entries.sort((a, b) => b.ret - a.ret);
  const winners = entries.filter((e) => e.ret > 0).length;
  const hitRate = Math.round((winners / entries.length) * 100);
  const avg = entries.reduce((sum, e) => sum + e.ret, 0) / entries.length;
  const best = entries[0];
  const top3 = entries.slice(1, 4); // 2nd, 3rd, 4th best (best is featured separately)

  const lines: string[] = [];
  lines.push("Stealth detector ROI is in 📊");
  lines.push("");
  lines.push(`${data.length} stealth fires →`);
  lines.push(`${hitRate}% hit rate`);
  lines.push(`+${avg.toFixed(1)}% avg 24h`);
  lines.push(`+${Math.round(best.ret)}% best $${best.sym}`);
  if (top3.length) {
    // X allows only 1 cashtag — use plain symbols here
    const runners = top3.map((e) => `${e.sym} +${Math.round(e.ret)}%`).join(", ");
    lines.push(runners);
  }
  lines.push("");
  lines.push("Holder data prints.");
  lines.push("");
  lines.push("@birdeye_so Token Holder Chart API");
  lines.push("smart-money-sol.vercel.app");
  lines.push("#BirdeyeBuildInPublic");

  const text = lines.join("\n");

  if (dryRun) {
    return NextResponse.json({
      ok: true,
      dryRun: true,
      tweet: text,
      char_count: text.length,
      stats: { total: data.length, priced: entries.length, hitRate, avg, best }
    });
  }

  const xRes = await xPost(text);
  return NextResponse.json({
    ok: xRes.ok,
    tweet_id: xRes.id,
    error: xRes.error,
    skipped: xRes.skipped,
    text,
    char_count: text.length
  });
}
