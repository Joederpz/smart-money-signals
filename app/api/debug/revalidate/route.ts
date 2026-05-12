/**
 * GET /api/debug/revalidate?tag=home-data
 *
 * Force-invalidate an unstable_cache tag so the next page render rebuilds
 * with fresh data. Use after manual DB edits or backfills.
 */
import { NextRequest, NextResponse } from "next/server";
import { revalidateTag, revalidatePath } from "next/cache";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!debugOk) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const tag = req.nextUrl.searchParams.get("tag");
  const path = req.nextUrl.searchParams.get("path");

  if (tag) revalidateTag(tag);
  if (path) revalidatePath(path);
  // Default: nuke home + key pages
  if (!tag && !path) {
    revalidateTag("home-data");
    revalidatePath("/", "page");
    revalidatePath("/track-record", "page");
    revalidatePath("/leaderboard", "page");
  }

  return NextResponse.json({ ok: true, tag, path });
}
