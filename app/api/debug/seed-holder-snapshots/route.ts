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
import { trendingTokens, safeTokenOverview, newTokens } from "@/lib/birdeye";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DELAY_MS = 800; // respect Birdeye rate limit (free tier ~50 rps, premium higher)
const MAX_CANDIDATES = 18; // keep total runtime under Vercel 60s function timeout
const PERSIST_EVERY = 4; // checkpoint every N successful fetches so partial progress survives timeouts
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

  // 1b. Get fresh launches (last 24h, min $1k liquidity) — these accumulate
  //     holders 5-20% in minutes, ideal stealth candidates. CRITICAL during
  //     contest cold-start: trending tokens are already pumping (filtered by
  //     price gate), but new listings are pre-cluster by definition.
  let newAddrs: string[] = [];
  try {
    const { items } = await newTokens(20, 1000);
    for (const t of items) {
      if (t.address) {
        newAddrs.push(t.address);
        trendingMeta[t.address] = { symbol: t.symbol };
      }
    }
  } catch (e: any) {
    console.error(`[seed-snapshots] newTokens failed: ${e.message}`);
  }

  // 2. Get tokens that fired signals in the last 7 days (avoid duplicates)
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: recentSignals } = await sb
    .from("signals")
    .select("token_address, token_symbol")
    .gte("detected_at", since)
    .order("detected_at", { ascending: false });

  const recentTokenAddrs = Array.from(new Set((recentSignals || []).map((s: any) => s.token_address)));

  // Load existing snapshot map up front so we can:
  //  (a) skip addresses we already have an old snapshot for (preserve oldest)
  //  (b) checkpoint progress incrementally
  const { data: existing } = await sb.from("app_state").select("value").eq("key", "holder_snapshots").maybeSingle();
  const existingMap: Record<string, { holders: number; ts: string; symbol?: string }> =
    (existing?.value as any) || {};

  // Prioritise: new_listing first (highest stealth probability), then trending,
  // then recent-signal tokens. New listings before contest cold-start = best shot
  // at fast holder growth qualifying for stealth.
  const allUnique = Array.from(new Set([...newAddrs, ...trendingAddrs, ...recentTokenAddrs]));
  const fresh = allUnique.filter((a) => !existingMap[a]);
  const allCandidates = fresh.slice(0, MAX_CANDIDATES);

  // 3. Fetch holder count for each (Birdeye token_overview already returns `holder`)
  let fetched = 0;
  let skipped = 0;
  const sample: Array<{ address: string; symbol?: string; holders: number }> = [];

  const persist = async () => {
    await sb.from("app_state").upsert({ key: "holder_snapshots", value: existingMap });
  };

  for (let i = 0; i < allCandidates.length; i++) {
    const addr = allCandidates[i];
    if (i > 0) await sleep(DELAY_MS);
    try {
      const meta = await safeTokenOverview(addr);
      if (meta && typeof meta.holder === "number" && meta.holder > 0) {
        // Only insert if missing — don't overwrite the older snapshot, that's our delta baseline.
        if (!existingMap[addr]) {
          existingMap[addr] = {
            holders: meta.holder,
            ts: new Date().toISOString(),
            symbol: meta.symbol || trendingMeta[addr]?.symbol
          };
          fetched++;
          if (sample.length < 5) {
            sample.push({ address: addr.slice(0, 12), symbol: existingMap[addr].symbol, holders: meta.holder });
          }
          // Checkpoint so partial progress survives a function timeout
          if (fetched % PERSIST_EVERY === 0) {
            try { await persist(); } catch {}
          }
        }
      } else {
        skipped++;
      }
    } catch (e: any) {
      skipped++;
      console.error(`[seed-snapshots] ${addr.slice(0, 8)}: ${e.message}`);
    }
  }

  // 4. Final flush
  await persist();

  return NextResponse.json({
    ok: true,
    candidates: allCandidates.length,
    fetched,
    skipped,
    totalStoredSnapshots: Object.keys(existingMap).length,
    sample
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
