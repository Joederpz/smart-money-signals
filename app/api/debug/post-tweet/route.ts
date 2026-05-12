/**
 * POST/GET /api/debug/post-tweet
 *
 * Fires an arbitrary single tweet through the configured X account.
 * Used for ad-hoc launch announcements (feature ships, sprint updates, etc.)
 * without piggy-backing on a signal.
 *
 * Auth: Bearer DEBUG_KEY
 * Body / query:
 *   text   — tweet content (≤280 chars; will be soft-truncated to 277 + "...")
 *   dry=1  — return what would be posted, don't actually call X
 */
import { NextRequest, NextResponse } from "next/server";
import { xPost } from "@/lib/xpost";

export const dynamic = "force-dynamic";

async function handle(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!process.env.DEBUG_KEY || auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const u = new URL(req.url);
  let text = u.searchParams.get("text") || "";
  let replyTo = u.searchParams.get("reply_to") || undefined;
  const dry = u.searchParams.get("dry") === "1";

  if (req.method === "POST") {
    try {
      const body = await req.json();
      if (!text) text = String(body?.text || "");
      if (!replyTo && body?.reply_to) replyTo = String(body.reply_to);
    } catch {}
  }

  text = text.trim();
  if (!text) {
    return NextResponse.json({ ok: false, error: "missing_text" }, { status: 400 });
  }
  if (text.length > 280) text = text.slice(0, 277) + "...";

  if (dry) {
    return NextResponse.json({ ok: true, dry: true, length: text.length, text, reply_to: replyTo });
  }

  const result = await xPost(text, replyTo ? { replyToId: replyTo } : undefined);
  return NextResponse.json({
    ok: result.ok,
    id: result.id,
    reply_to: replyTo,
    skipped: result.skipped,
    error: result.error,
    length: text.length,
    text
  });
}

export async function GET(req: NextRequest) {
  return handle(req);
}

export async function POST(req: NextRequest) {
  return handle(req);
}
