/**
 * Debug: pre-seed holder snapshots for the stealth-accumulation cold start.
 *
 * Called once after Phase 1 ships. Fetches Birdeye `holder` count for top
 * trending tokens + recent-signal tokens, stores them in app_state under
 * key `holder_snapshots` as `{ [address]: { holders, ts, symbol } }`.
 *
 * The stealth detector reads this map AS A FALLBACK when no signal in the
 * lookback window has `meta.holderCount` for the token. After the first
 * real stealth signal fires, this seed becomes redundant — the signals
 * table starts carrying its own holder history naturally.
 *
 * Auth: Bearer DEBUG_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { trendingTokens, safeTokenOverview } from "@/lib/birdeye";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DELAY_MS = 1300; // respect Birdeye rate limit
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (process.env.DEBUG_KEY && auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();

  // 1. Get top trending tokens (free Birdeye call, already cached on hot path)
  let trendingAddrs: string[] = [];
  let trendingMeta: Record<string, { symbol?: string }> = {};
  try {
    const { tokens } = await trendingTokens(20, 0);
    for (const t of tokens) {
      if (t.address) {
        trendingAddrs.push(t.address);
        trendingMeta[t.address] = { symbol: t.symbol };
      }
    }
  } catch (e: any) {
    return NextResponse.json({ error: `trendingTokens failed: ${e.message}` }, { status: 500 });
  }

  // 2. Get tokens that fired signals in the last 7 days (avoid duplicates)
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: recentSignals } = await sb
    .from("signals")
    .select("token_address, token_symbol")
    .gte("detected_at", since)
    .order("detected_at", { ascending: false });

  const recentTokenAddrs = Array.from(new Set((recentSignals || []).map((s: any) => s.token_address)));
  const allCandidates = Array.from(new Set([...trendingAddrs, ...recentTokenAddrs])).slice(0, 30);

  // 3. Fetch holder count for each (Birdeye token_overview already returns `holder`)
  const snapshots: Record<string, { holders: number; ts: string; symbol?: string }> = {};
  let fetched = 0;
  let skipped = 0;

  for (let i = 0; i < allCandidates.length; i++) {
    const addr = allCandidates[i];
    if (i > 0) await sleep(DELAY_MS);
    try {
      const meta = await safeTokenOverview(addr);
      if (meta && typeof meta.holder === "number" && meta.holder > 0) {
        snapshots[addr] = {
          holders: meta.holder,
          ts: new Date().toISOString(),
          symbol: meta.symbol || trendingMeta[addr]?.symbol
        };
        fetched++;
      } else {
        skipped++;
      }
    } catch (e: any) {
      skipped++;
      console.error(`[seed-snapshots] ${addr.slice(0, 8)}: ${e.message}`);
    }
  }

  // 4. Persist to app_state — merge with any existing snapshots so we accumulate
  //    over time rather than overwrite.
  const { data: existing } = await sb.from("app_state").select("value").eq("key", "holder_snapshots").maybeSingle();
  const existingMap = (existing?.value as Record<string, any>) || {};
  // Only overwrite if the new snapshot is newer (preserves OLDER snapshots if we re-seed)
  for (const [addr, snap] of Object.entries(snapshots)) {
    if (!existingMap[addr] || new Date(snap.ts).getTime() > new Date(existingMap[addr].ts).getTime()) {
      // Actually, we want to KEEP the older snapshot for delta computation.
      // So only insert if missing — don't overwrite.
      if (!existingMap[addr]) existingMap[addr] = snap;
    }
  }

  await sb.from("app_state").upsert({ key: "holder_snapshots", value: existingMap });

  return NextResponse.json({
    ok: true,
    candidates: allCandidates.length,
    fetched,
    skipped,
    totalStoredSnapshots: Object.keys(existingMap).length,
    sample: Object.entries(snapshots).slice(0, 5).map(([addr, snap]) => ({
      address: addr.slice(0, 12),
      symbol: snap.symbol,
      holders: snap.holders
    }))
  });
}

// GET — read current state without modifying
export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (process.env.DEBUG_KEY && auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const sb = adminClient();
  const { data } = await sb.from("app_state").select("value").eq("key", "holder_snapshots").maybeSingle();
  const map = (data?.value as Record<string, any>) || {};
  const entries = Object.entries(map).map(([addr, snap]: any) => ({
    address: addr.slice(0, 12) + "...",
    symbol: snap.symbol,
    holders: snap.holders,
    ageMin: Math.round((Date.now() - new Date(snap.ts).getTime()) / 60000)
  }));
  return NextResponse.json({
    ok: true,
    count: entries.length,
    entries
  });
}
