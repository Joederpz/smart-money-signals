/**
 * GET /api/cron/ai-digest
 *
 * Generates a daily AI-narrated summary of signal activity (top calls,
 * hit rate, standout patterns) and broadcasts to Telegram + X.
 *
 * Schedule via Hetzner cron once daily — typically at the end of a UTC day
 * so the digest captures a full session.
 *
 * Auth: Bearer CRON_SECRET
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { tgBroadcast } from "@/lib/telegram";
import { xPost } from "@/lib/xpost";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SYSTEM_PROMPT =
  "You write concise crypto signal recap tweets for the Smart Money Signals product on Solana. " +
  "Tone: confident, slightly playful, builder-credible. Never hype or shill — let the numbers speak. " +
  "Output a SINGLE social-post style summary in ≤240 chars. No hashtags spam. " +
  "Use 1-2 well-placed emojis max. Reference specific tokens by their $TICKER.";

async function grokSummarize(prompt: string): Promise<string | null> {
  if (!process.env.XAI_API_KEY) return null;
  try {
    const res = await fetch("https://api.x.ai/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${process.env.XAI_API_KEY}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: "grok-4-fast-non-reasoning",
        max_tokens: 200,
        temperature: 0.5,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: prompt }
        ]
      })
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { choices: Array<{ message: { content: string } }> };
    return (j.choices?.[0]?.message?.content || "").trim() || null;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  // Pull last 24h signals with PnL/peak
  const { data: signals } = await sb
    .from("signals")
    .select("id, token_symbol, kind, score, peak_pct, pnl_pct, detected_at")
    .gte("detected_at", since)
    .order("score", { ascending: false });

  if (!signals || signals.length === 0) {
    return NextResponse.json({ ok: true, note: "no signals in last 24h, skipping digest" });
  }

  // Compute stats
  const total = signals.length;
  const byKind: Record<string, number> = {};
  for (const s of signals) byKind[s.kind || "buy"] = (byKind[s.kind || "buy"] || 0) + 1;

  const withPeak = signals.filter((s: any) => s.peak_pct != null);
  const wins = withPeak.filter((s: any) => s.peak_pct > 0).length;
  const hitRate = withPeak.length > 0 ? Math.round((wins / withPeak.length) * 100) : null;
  const avgPeak = withPeak.length > 0
    ? withPeak.reduce((s: number, sig: any) => s + sig.peak_pct, 0) / withPeak.length
    : null;

  const topByPeak = [...withPeak].sort((a: any, b: any) => b.peak_pct - a.peak_pct).slice(0, 3);

  // Build context for Grok
  const factSheet = [
    `Signals last 24h: ${total} (${Object.entries(byKind).map(([k, n]) => `${n} ${k}`).join(", ")})`,
    hitRate != null ? `Peak hit rate: ${hitRate}% (${wins}/${withPeak.length} positive)` : null,
    avgPeak != null ? `Avg peak: ${avgPeak >= 0 ? "+" : ""}${avgPeak.toFixed(1)}%` : null,
    topByPeak.length > 0
      ? `Top calls: ${topByPeak.map((s: any) => `$${s.token_symbol} +${Math.round(s.peak_pct)}%`).join(", ")}`
      : null
  ].filter(Boolean).join("\n");

  const userPrompt =
    `Write a single daily-digest tweet for Smart Money Signals' Solana memecoin tracking. ` +
    `Use these facts:\n\n${factSheet}\n\n` +
    `Mention the standout token by $TICKER. Stay under 240 chars. ` +
    `No "today" filler, no "stay tuned". Lead with the numbers or the best call.`;

  let aiText = await grokSummarize(userPrompt);

  // Rule-based fallback if AI fails
  if (!aiText) {
    const top = topByPeak[0];
    aiText = `📊 Last 24h: ${total} signals fired${hitRate != null ? `, ${hitRate}% peak hit rate` : ""}.${top ? ` Top call: $${top.token_symbol} +${Math.round(top.peak_pct)}%.` : ""}\n\nsmart-money-sol.vercel.app`;
  }

  // Broadcast to Telegram + X (parallel, both fire-and-forget tolerant)
  const xText = aiText.length > 280 ? aiText.slice(0, 277) + "..." : aiText;
  const [tgSent, xResult] = await Promise.all([
    tgBroadcast({ text: aiText }),
    xPost(xText).catch((e) => ({ ok: false, error: String(e?.message || e) }))
  ]);
  const xPosted = (xResult as any)?.ok === true || (xResult as any)?.id != null;

  // Log the digest so we have a history
  await sb.from("app_state").upsert({
    key: "last_ai_digest",
    value: {
      at: new Date().toISOString(),
      text: aiText,
      signals_count: total,
      tg_recipients: tgSent,
      x_posted: xPosted
    }
  });

  return NextResponse.json({
    ok: true,
    summary: aiText,
    stats: { total, hitRate, avgPeak, topByPeak: topByPeak.map((s: any) => ({ sym: s.token_symbol, peak: s.peak_pct })) },
    tg_sent: tgSent,
    x_posted: xPosted,
    x_result: xResult
  });
}
