/**
 * GET /api/debug/test-channel-post
 *
 * Fires a one-off test message to TELEGRAM_CHANNEL_ID only — verifies the
 * bot has "Post Messages" admin permission in the configured channel.
 *
 * Auth: DEBUG_KEY
 */
import { NextRequest, NextResponse } from "next/server";
import { tgSend } from "@/lib/telegram";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!process.env.DEBUG_KEY || auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const channelId = process.env.TELEGRAM_CHANNEL_ID;
  if (!channelId) {
    return NextResponse.json(
      { ok: false, error: "TELEGRAM_CHANNEL_ID not set" },
      { status: 503 }
    );
  }

  const text =
    "🧪 <b>Channel posting wired</b>\n\n" +
    "If you can see this in the channel, the bot is configured correctly and every new Smart Money signal will mirror here automatically.\n\n" +
    `Sent: ${new Date().toISOString()}`;

  const r = await tgSend({ text }, channelId);
  return NextResponse.json({
    ok: r.ok,
    channel_id_redacted: String(channelId).slice(0, 6) + "…" + String(channelId).slice(-4),
    delivered: r.ok,
    error: (r as any).error,
    hint: !r.ok
      ? "Most common cause: bot is not an admin in the channel, OR doesn't have 'Post Messages' permission. Channel Settings → Administrators → Add Admin → @PhantomEdgeSmartMoneyBot."
      : undefined
  });
}
