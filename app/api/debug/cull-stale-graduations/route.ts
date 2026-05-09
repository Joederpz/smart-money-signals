/**
 * One-shot: delete false-positive graduation signals.
 *
 * Background: when the graduation detector first deployed, it fired on every
 * pump.fun-suffix token in our pool that had high liquidity — including
 * established tokens that graduated weeks/months ago (Rudi, Punch, $WIF-style
 * names). The fresh-snapshot gate added afterwards prevents future false
 * positives, but doesn't undo the historical noise.
 *
 * This endpoint deletes graduation signals where the corresponding pool
 * snapshot is OLDER than 48h (i.e., we've been tracking the token longer
 * than the graduation gate allows — meaning it's not a fresh graduation).
 *
 * POST with { dryRun: true } to preview, { dryRun: false } to execute.
 *
 * Auth: Bearer DEBUG_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!process.env.DEBUG_KEY || auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const dryRun = body.dryRun !== false;
  const ids: number[] | null = Array.isArray(body.ids) ? body.ids : null;

  const sb = adminClient();

  let stale: any[] = [];

  if (ids) {
    // Direct ID-list mode: delete specifically these graduation signals.
    const { data } = await sb
      .from("signals")
      .select("id, token_symbol, token_address, detected_at")
      .in("id", ids)
      .eq("kind", "graduation");
    stale = data || [];
  } else {
    // Heuristic mode: graduations on tokens whose snapshot is OLDER than 48h
    // (i.e., the snapshot pre-existed the fresh-snapshot gate; not a fresh graduation).
    const { data: snapData } = await sb
      .from("app_state")
      .select("value")
      .eq("key", "holder_snapshots")
      .maybeSingle();
    const snaps = (snapData?.value as Record<string, any>) || {};

    const { data: grads } = await sb
      .from("signals")
      .select("id, token_symbol, token_address, detected_at")
      .eq("kind", "graduation");

    const STALE_MS = 48 * 60 * 60 * 1000;
    stale = (grads || []).filter((g: any) => {
      const snap = snaps[g.token_address];
      if (!snap?.ts) return true;
      return Date.now() - new Date(snap.ts).getTime() >= STALE_MS;
    });
  }

  if (dryRun) {
    return NextResponse.json({
      ok: true,
      dryRun: true,
      total_graduations: grads?.length || 0,
      would_delete: stale.length,
      sample: stale.slice(0, 10).map((g: any) => ({
        id: g.id,
        symbol: g.token_symbol,
        detected_at: g.detected_at
      }))
    });
  }

  const delIds = stale.map((g: any) => g.id);
  if (!delIds.length) return NextResponse.json({ ok: true, deleted: 0 });

  // Also remove related rows from posts to avoid orphan FK refs
  await sb.from("posts").delete().in("signal_id", delIds);
  const { error } = await sb.from("signals").delete().in("id", delIds);
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true, deleted: delIds.length, ids: delIds });
}
