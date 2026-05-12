/**
 * GET /api/debug/test-admin-alert
 *
 * Fires a one-off test message to TELEGRAM_ADMIN_CHAT_ID only — never
 * broadcasts to public subscribers. Confirms the admin-alert path
 * (Birdeye CU exhaustion, etc.) is wired correctly.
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
  const adminChatId = process.env.TELEGRAM_ADMIN_CHAT_ID;
  if (!adminChatId) {
    return NextResponse.json(
      { ok: false, error: "TELEGRAM_ADMIN_CHAT_ID not set" },
      { status: 503 }
    );
  }

  const text =
    "🧪 <b>Admin alert test</b>\n\n" +
    "This message went to <b>you only</b> — public subscribers did NOT receive it.\n\n" +
    "Future Birdeye CU-exhaustion alerts (the 'rotate BIRDEYE_API_KEY' message) will land here.\n\n" +
    `Sent: ${new Date().toISOString()}`;

  const r = await tgSend({ text }, adminChatId);
  return NextResponse.json({
    ok: r.ok,
    admin_chat_id_redacted: String(adminChatId).slice(0, 3) + "…" + String(adminChatId).slice(-3),
    delivered: r.ok,
    error: (r as any).error
  });
}
