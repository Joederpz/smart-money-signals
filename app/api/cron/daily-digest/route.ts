/**
 * Cron: send a daily digest DM to every subscriber.
 * Runs once a day at e.g. 9am via cron-job.org.
 *
 * Picks top 3 signals from yesterday by combined PnL impact.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient, publicClient } from "@/lib/db";
import { tgSend } from "@/lib/telegram";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = publicClient();
  if (!sb) return NextResponse.json({ ok: false, error: "no db" });

  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const { data: signals } = await sb
    .from("signals")
    .select("id, token_symbol, score, buyer_count, pnl_pct, kind, combined_volume_usd")
    .gte("detected_at", dayAgo)
    .order("score", { ascending: false })
    .limit(20);

  const top = (signals || []).slice(0, 3);
  const all = signals || [];
  const tracked = all.filter((s: any) => s.pnl_pct != null);
  const winners = tracked.filter((s: any) => (s.pnl_pct || 0) > 0).length;
  const hitRate = tracked.length ? Math.round((winners / tracked.length) * 100) : null;
  const avgPnl = tracked.length ? tracked.reduce((s: number, x: any) => s + (x.pnl_pct || 0), 0) / tracked.length : 0;

  if (!all.length) return NextResponse.json({ ok: true, sent: 0, reason: "no signals yesterday" });

  const lines = [
    `☀️ <b>Daily Digest · last 24h</b>`,
    ``,
    `${all.length} signals fired · hit rate ${hitRate ?? "—"}% · avg ${avgPnl > 0 ? "+" : ""}${avgPnl.toFixed(1)}%`,
    ``,
    `<b>Top 3:</b>`,
    ...top.map((s: any, i: number) => {
      const sym = s.token_symbol || `#${s.id}`;
      const pnl = s.pnl_pct != null ? ` · ${s.pnl_pct > 0 ? "+" : ""}${s.pnl_pct.toFixed(1)}%` : "";
      const tag = s.kind === "sell" ? " 🔴 EXIT" : "";
      return `${i + 1}. <a href="https://smart-money-sol.vercel.app/signal/${s.id}">${sym}</a> · score ${Math.round(s.score)} · ${s.buyer_count} buyers${pnl}${tag}`;
    }),
    ``,
    `Full stats: https://smart-money-sol.vercel.app/stats`
  ];
  const text = lines.join("\n");

  // Fan out
  const { data: subs } = await sb.from("subscriptions").select("chat_id").eq("wallet", "*");
  const chatIds = Array.from(new Set((subs || []).map((r: any) => String(r.chat_id))));
  let sent = 0;
  for (const id of chatIds) {
    const r = await tgSend(text, id);
    if (r.ok) sent += 1;
    await new Promise((r) => setTimeout(r, 50));
  }

  return NextResponse.json({ ok: true, sent, signals: all.length });
}
