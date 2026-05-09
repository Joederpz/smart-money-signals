/**
 * One-shot: remove snapshot entries with holders <= 25 (likely captured by
 * the old getTokenLargestAccounts method which caps at 20). The new
 * pump-scan + refresh-pool now use DAS getTokenAccounts (up to 1000
 * holders), so re-seeded baselines are accurate.
 *
 * Wipe these capped snapshots so they get re-discovered with correct
 * baselines on the next pump-scan run, instead of producing artifact
 * stealth fires (apparent +200% growth that's really baseline-mismatch).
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

  const url = new URL(req.url);
  const dryRun = url.searchParams.get("dryRun") === "1";
  const threshold = parseInt(url.searchParams.get("threshold") || "25");

  const sb = adminClient();
  const { data } = await sb
    .from("app_state")
    .select("value")
    .eq("key", "holder_snapshots")
    .maybeSingle();
  const snaps = (data?.value as Record<string, any>) || {};

  const before = Object.keys(snaps).length;
  const toRemove: string[] = [];
  for (const [addr, s] of Object.entries(snaps) as any) {
    if (typeof s?.holders !== "number") continue;
    if (s.holders <= threshold) toRemove.push(addr);
  }

  if (dryRun) {
    return NextResponse.json({
      ok: true,
      dryRun: true,
      pool_before: before,
      would_remove: toRemove.length,
      sample: toRemove.slice(0, 10).map((a) => ({
        addr: a.slice(0, 12),
        symbol: snaps[a]?.symbol,
        holders: snaps[a]?.holders
      }))
    });
  }

  for (const a of toRemove) delete snaps[a];
  await sb.from("app_state").upsert({ key: "holder_snapshots", value: snaps });

  return NextResponse.json({
    ok: true,
    pool_before: before,
    pool_after: Object.keys(snaps).length,
    removed: toRemove.length
  });
}
