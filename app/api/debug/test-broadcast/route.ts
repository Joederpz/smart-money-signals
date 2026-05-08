/**
 * GET /api/debug/test-broadcast
 * Sends a one-off "test broadcast" to all wallet="*" subscribers.
 * Useful for verifying bot token + subscriber list are healthy.
 */
import { NextRequest, NextResponse } from "next/server";
import { tgBroadcast } from "@/lib/telegram";
import { publicClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!debugOk) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = publicClient();
  const { count } = sb
    ? await sb.from("subscriptions").select("*", { count: "exact", head: true }).eq("wallet", "*")
    : { count: null };

  const text = `🧪 <b>Test broadcast</b>\n\nThis is a diagnostic message from the detect-signals pipeline. If you're seeing this, broadcast delivery is working correctly.\n\nTime: ${new Date().toISOString()}`;

  const sent = await tgBroadcast(text);

  return NextResponse.json({
    ok: true,
    subscribers: count || 0,
    delivered: sent,
    interpretation:
      sent === 0 && (count || 0) > 0
        ? "Subscribers exist but messages aren't delivering — bot token issue OR users blocked the bot"
        : sent > 0 && sent === (count || 0)
          ? "All subscribers received the message — pipeline healthy"
          : sent > 0
            ? `Partial delivery: ${sent} of ${count} got it. Some chat_ids may be invalid.`
            : "No subscribers — users need to /start the bot to receive broadcasts"
  });
}
