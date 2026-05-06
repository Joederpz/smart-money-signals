/**
 * Cron: daily auto-import of high-quality wallets from Birdeye.
 *
 * Quality filter: a candidate must appear in MULTIPLE time-window leaderboards
 * (today / yesterday / weekly / monthly) — this filters out one-shot luck and
 * favors consistently-profitable traders.
 *
 * - Pulls top-10 from each of 4 windows (40 raw candidates → ~25 unique)
 * - Counts how many windows each address appears in
 * - Keeps only those appearing in ≥ MIN_WINDOWS (default 2)
 * - Adds top-N not already tracked, queues them for polling
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BASE = "https://public-api.birdeye.so";
const MAX_IMPORT = 25; // max new wallets per run
const MIN_WINDOWS = parseInt(process.env.AUTO_IMPORT_MIN_WINDOWS || "2");

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const apiKey = process.env.BIRDEYE_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "BIRDEYE_API_KEY not set" }, { status: 500 });

  const headers = { "x-api-key": apiKey, "x-chain": "solana" };
  // Valid Birdeye type values: today | yesterday | 1W | 1M
  const windows = ["today", "yesterday", "1W", "1M"];

  // Fetch sequentially with rate-limit-friendly delays (Birdeye free tier ~1 req/sec)
  const perWindow: Record<string, any[]> = {};
  for (const w of windows) {
    try {
      const r = await fetch(
        `${BASE}/trader/gainers-losers?type=${w}&sort_by=PnL&sort_type=desc&offset=0&limit=10`,
        { headers }
      );
      if (r.ok) {
        const json = await r.json();
        perWindow[w] = json?.data?.items || [];
      } else {
        perWindow[w] = [];
      }
    } catch {
      perWindow[w] = [];
    }
    // 1.2s delay between calls to respect rate limit
    await new Promise((res) => setTimeout(res, 1200));
  }

  // Build address → { count, sumPnl, bestWinRate, windows[] }
  type Stats = { count: number; sumPnl: number; bestWinRate: number; windows: string[]; data: any };
  const byAddress: Record<string, Stats> = {};
  for (const w of windows) {
    for (const item of perWindow[w] || []) {
      if (!item.address) continue;
      const cur = byAddress[item.address] || {
        count: 0,
        sumPnl: 0,
        bestWinRate: 0,
        windows: [],
        data: item
      };
      cur.count += 1;
      cur.sumPnl += item.pnl ?? item.PnL ?? 0;
      cur.bestWinRate = Math.max(cur.bestWinRate, item.winRate ?? 0);
      cur.windows.push(w);
      cur.data = item;
      byAddress[item.address] = cur;
    }
  }

  // Filter: must appear in MIN_WINDOWS or more
  const qualified = Object.entries(byAddress)
    .filter(([_, s]) => s.count >= MIN_WINDOWS)
    .sort(([, a], [, b]) => b.sumPnl - a.sumPnl)
    .map(([address, s]) => ({ address, ...s }));

  if (!qualified.length) {
    return NextResponse.json({
      ok: true,
      imported: 0,
      message: `No wallets appeared in ≥${MIN_WINDOWS} time windows`,
      sampledFromWindows: windows.map((w) => ({ w, n: perWindow[w]?.length || 0 }))
    });
  }

  const sb = adminClient();
  const { data: existing } = await sb
    .from("wallets")
    .select("address")
    .in("address", qualified.map((q) => q.address));
  const existingSet = new Set((existing || []).map((w: any) => w.address));

  const newCandidates = qualified.filter((q) => !existingSet.has(q.address)).slice(0, MAX_IMPORT);
  if (!newCandidates.length) {
    return NextResponse.json({
      ok: true,
      imported: 0,
      qualified: qualified.length,
      alreadyTracked: existingSet.size,
      message: "All qualified candidates already tracked"
    });
  }

  // Insert with seeded data from Birdeye (use today's PnL as initial estimate)
  const rows = newCandidates.map((c) => ({
    address: c.address,
    label: null,
    pnl_30d_usd: c.data.pnl ?? c.data.PnL ?? 0,
    win_rate: c.data.winRate ?? 0,
    trades_30d: c.data.tradeCount ?? c.data.numTrade ?? 0,
    rank: null,
    last_polled_at: null
  }));

  const { data: inserted, error } = await sb
    .from("wallets")
    .upsert(rows, { onConflict: "address", ignoreDuplicates: true })
    .select("address");

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    imported: inserted?.length ?? newCandidates.length,
    sample: newCandidates.slice(0, 5).map((c) => ({
      address: c.address,
      windows: c.windows,
      sumPnl: Math.round(c.sumPnl)
    })),
    stats: {
      windowSizes: windows.map((w) => ({ w, n: perWindow[w]?.length || 0 })),
      uniqueCandidates: Object.keys(byAddress).length,
      qualified: qualified.length,
      alreadyTracked: existingSet.size
    }
  });
}
