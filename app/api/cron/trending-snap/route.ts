/**
 * GET /api/cron/trending-snap
 *
 * Expands the holder-snapshot pool beyond pump.fun discovery. Pulls top
 * Birdeye-trending tokens (which spans Raydium, Meteora, Orca, PumpSwap,
 * Lifinity — every DEX Birdeye indexes), captures current holder counts,
 * and adds them to `app_state.holder_snapshots`.
 *
 * Downstream: the stealth + bleed detectors then track these tokens for
 * holder-growth and holder-bleed patterns the same way they track pump.fun
 * mints. Cross-DEX coverage without changing detector code.
 *
 * Schedule every 30 min via Hetzner cron. Caps the snapshot pool to avoid
 * runaway growth — old snapshots stay (stealth lookback handles freshness).
 *
 * Auth: Bearer CRON_SECRET
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { trendingTokens, liveHolderCount } from "@/lib/birdeye";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_TOKENS = parseInt(process.env.TRENDING_SNAP_MAX || "50");

// Known quote/stablecoin/LSD addresses to skip
const SKIP_ADDRESSES = new Set([
  "So11111111111111111111111111111111111111112",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1"
]);

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();

  // 1. Pull top trending tokens from Birdeye (cross-DEX).
  // Birdeye caps limit at 20 per request — paginate to reach MAX_TOKENS.
  let tokens: Array<{ address: string; symbol?: string; name?: string }> = [];
  try {
    const pageSize = 20;
    const pages = Math.ceil(Math.min(MAX_TOKENS, 200) / pageSize);
    for (let p = 0; p < pages; p++) {
      const { tokens: page } = await trendingTokens(pageSize, p * pageSize);
      const filtered = (page as any[]).filter(t => t?.address && !SKIP_ADDRESSES.has(t.address));
      tokens.push(...filtered);
      if (!page?.length || page.length < pageSize) break;
    }
  } catch (e: any) {
    // Soft-fail on rate-limit / CU exhaustion. Birdeye returns:
    //   "Compute units usage limit exceeded"  → monthly cap on this key
    //   "Too many requests" (HTTP 429)        → per-minute throttle
    // Both recover on their own. Returning 500 fills logs and flags
    // dashboard red. Return 200 + skipped so cron keeps cycling.
    const msg = String(e?.message || "");
    const isCuExhausted = msg.includes("Compute units usage limit exceeded");
    const isRateLimited = msg.includes("429") || msg.includes("Too many requests");
    if (isCuExhausted || isRateLimited) {
      return NextResponse.json({
        ok: true,
        skipped: true,
        reason: isCuExhausted ? "birdeye_cu_exhausted" : "birdeye_rate_limited",
        note: "Non-blocking: trending pool growth paused. Existing snapshots and signal flow are unaffected."
      });
    }
    return NextResponse.json({ ok: false, error: "trending fetch failed", detail: e?.message }, { status: 500 });
  }
  if (!tokens.length) return NextResponse.json({ ok: true, scanned: 0, note: "no trending tokens" });

  // 2. Load existing snapshots so we don't double-capture freshly-added tokens
  const { data: snapData } = await sb
    .from("app_state")
    .select("value")
    .eq("key", "holder_snapshots")
    .maybeSingle();
  const snaps: Record<string, any> = (snapData?.value as any) || {};

  // 3. For each token not in snapshots (or stale > 24h), fetch holder count
  let added = 0;
  let updated = 0;
  let failed = 0;
  const sample: Array<{ addr: string; symbol?: string; holders: number }> = [];

  for (const tok of tokens) {
    const existing = snaps[tok.address];
    const ageHours = existing?.ts
      ? (Date.now() - new Date(existing.ts).getTime()) / (1000 * 60 * 60)
      : Infinity;
    // Skip if we already have a fresh snapshot (<24h old)
    if (ageHours < 24) continue;

    let holders: number | null = null;
    try {
      holders = await liveHolderCount(tok.address);
    } catch {
      failed++;
      continue;
    }
    if (holders == null || holders <= 0) { failed++; continue; }

    snaps[tok.address] = {
      holders,
      ts: new Date().toISOString(),
      symbol: tok.symbol ?? null,
      source: "trending"
    };
    if (existing) updated++; else added++;
    if (sample.length < 5) sample.push({ addr: tok.address.slice(0, 12), symbol: tok.symbol, holders });
  }

  // 4. Persist snapshot pool — RACE FIX: re-read + merge to avoid stomping
  // on entries added by pump-scan / refresh-pool during our run window.
  // See pump-scan/route.ts for the full explanation.
  const { data: fresh } = await sb.from("app_state").select("value").eq("key", "holder_snapshots").maybeSingle();
  const live: Record<string, any> = (fresh?.value as any) || {};
  const merged = { ...live, ...snaps };
  await sb.from("app_state").upsert({ key: "holder_snapshots", value: merged });

  // Heartbeat for /api/debug/system-check
  await sb.from("app_state").upsert({
    key: "last_trending_snap",
    value: {
      at: new Date().toISOString(),
      scanned: tokens.length,
      added,
      refreshed: updated,
      pool_size: Object.keys(snaps).length
    }
  });

  return NextResponse.json({
    ok: true,
    trending_scanned: tokens.length,
    added_new: added,
    refreshed: updated,
    failed,
    pool_size_now: Object.keys(snaps).length,
    sample
  });
}
