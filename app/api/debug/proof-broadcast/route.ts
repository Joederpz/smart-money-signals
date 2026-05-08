/**
 * One-shot Telegram broadcast: the HANTA proof story.
 *
 * Posts a curated "Smart Money called the top" announcement to all global
 * subscribers, with a button linking to the actual /signal/211 page.
 *
 * Auth: Bearer DEBUG_KEY. Idempotent at the application level (won't broadcast
 * twice if you don't want it to) — the gate is app_state.proof_broadcast_at.
 *
 * Pass ?force=1 to re-fire even if the gate is set.
 */
import { NextRequest, NextResponse } from "next/server";
import { tgBroadcast } from "@/lib/telegram";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!process.env.DEBUG_KEY || auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "1";

  const sb = adminClient();

  // Idempotency gate
  if (!force) {
    const { data: flag } = await sb
      .from("app_state")
      .select("value")
      .eq("key", "proof_broadcast_at")
      .maybeSingle();
    if (flag?.value) {
      return NextResponse.json({
        ok: false,
        already_sent: flag.value,
        hint: "Already broadcast. Add ?force=1 to re-fire."
      });
    }
  }

  const signalUrl = "https://smart-money-sol.vercel.app/signal/211";

  const text =
    `📈 <b>SMART MONEY CALLED THE TOP — $HANTA</b>\n\n` +
    `Cluster <b>SELL</b> fired at <b>$977K liquidity</b> (mcap $9.7M).\n` +
    `Same wallets bought in at <b>$27K</b> just 5h earlier.\n\n` +
    `<b>+3,500% in the cycle.</b> In and out, both caught.\n\n` +
    `Three signal types now live, built on @birdeye_data:\n` +
    `🚨 Cluster · 👑 Elite · 🦅 Stealth (NEW)`;

  const reply_markup = {
    inline_keyboard: [
      [{ text: "🔍 View HANTA signal #211", url: signalUrl }],
      [{ text: "🌐 Open Smart Money Signals", url: "https://smart-money-sol.vercel.app" }]
    ]
  };

  const sent = await tgBroadcast({ text, reply_markup });

  await sb.from("app_state").upsert({
    key: "proof_broadcast_at",
    value: { at: new Date().toISOString(), delivered: sent }
  });

  return NextResponse.json({ ok: true, delivered: sent });
}
