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
  // Reject overlong text rather than silently truncating — a slice destroys
  // trailing URLs, which is exactly what we don't want for launch tweets.
  // Pass ?force_truncate=1 if you genuinely want the slice behavior.
  if (text.length > 280) {
    const force = u.searchParams.get("force_truncate") === "1";
    if (!force) {
      return NextResponse.json(
        { ok: false, error: "text_too_long", length: text.length, max: 280 },
        { status: 400 }
      );
    }
    text = text.slice(0, 277) + "...";
  }

  if (dry) {
    return NextResponse.json({ ok: true, dry: true, length: text.length, text, reply_to: replyTo });
  }

  // bypassPause=true so admin-triggered manual posts still fire even when
  // BROADCASTS_PAUSED=true is gating the auto fan-out.
  const result = await xPost(text, { ...(replyTo ? { replyToId: replyTo } : {}), bypassPause: true });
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
