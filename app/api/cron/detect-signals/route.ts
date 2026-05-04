/**
 * Cron: detect signals from recent trades and post to Telegram + X.
 * Schedule every 2-5 min after poll-wallets.
 */
import { NextRequest, NextResponse } from "next/server";
import { detectSignals, persistSignals, scoreSignal } from "@/lib/signals";
import { adminClient } from "@/lib/db";
import { tgBroadcast, formatSignalMessage } from "@/lib/telegram";
import { xPost, formatXSignal } from "@/lib/xpost";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const candidates = await detectSignals();
  const ids = await persistSignals(candidates);

  // Post the new signals (highest score first)
  const sb = adminClient();
  const { data: newSigs } = await sb
    .from("signals")
    .select("*")
    .in("id", ids.length ? ids : [-1])
    .order("score", { ascending: false });

  const posted: any[] = [];
  for (const s of newSigs || []) {
    const sent = await tgBroadcast(formatSignalMessage(s as any));
    if (sent > 0) {
      await sb.from("posts").insert({ signal_id: s.id, channel: "telegram" });
    }

    // X posting: gated by score AND daily cap to protect free tier (500/mo).
    const minScore = parseFloat(process.env.X_MIN_SCORE || "75");
    const dailyLimit = parseInt(process.env.X_DAILY_LIMIT || "5");
    if (s.score >= minScore) {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { count } = await sb
        .from("posts")
        .select("*", { count: "exact", head: true })
        .eq("channel", "x")
        .gte("posted_at", since);
      if ((count || 0) < dailyLimit) {
        const xRes = await xPost(formatXSignal(s as any));
        if (xRes.ok) {
          await sb.from("posts").insert({ signal_id: s.id, channel: "x", external_id: xRes.id });
        }
      }
    }
    posted.push({ id: s.id, symbol: s.token_symbol, score: s.score });
  }

  return NextResponse.json({
    ok: true,
    candidates: candidates.length,
    persisted: ids.length,
    posted
  });
}
