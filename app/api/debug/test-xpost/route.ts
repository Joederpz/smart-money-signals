/**
 * GET /api/debug/test-xpost
 *
 * Triggers a single X post using the most recent qualifying signal.
 * Useful for verifying X auth + post format without waiting for an organic signal.
 *
 * Query params:
 *   ?id=123  — specific signal ID (defaults to latest)
 *   ?dryRun=1 — return formatted text without posting
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { xPost, formatXSignal } from "@/lib/xpost";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!debugOk) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  const dryRun = searchParams.get("dryRun") === "1";

  const sb = adminClient();
  let query = sb
    .from("signals")
    .select("*")
    .eq("kind", "buy")
    .gte("score", 35)
    .order("detected_at", { ascending: false })
    .limit(1);
  if (id) query = sb.from("signals").select("*").eq("id", parseInt(id)).limit(1) as any;

  const { data } = await query;
  if (!data || !data.length) {
    return NextResponse.json({ error: "no signal found" }, { status: 404 });
  }
  const signal = data[0];
  const text = formatXSignal(signal as any);

  if (dryRun) {
    return NextResponse.json({
      ok: true,
      dryRun: true,
      signal: {
        id: signal.id,
        symbol: signal.token_symbol,
        score: signal.score,
        peak_pct: signal.peak_pct
      },
      tweetText: text,
      charCount: text.length
    });
  }

  const result = await xPost(text);
  return NextResponse.json({
    ok: result.ok,
    signal_id: signal.id,
    tweet_id: result.id,
    error: result.error,
    skipped: result.skipped,
    text
  });
}
