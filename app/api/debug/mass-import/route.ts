/**
 * POST /api/debug/mass-import
 * Aggressively pulls wallets from Birdeye to expand the tracked set.
 * Hits gainers-losers across all 4 time windows × multiple pages.
 *
 * Body: { target?: number }  default 150 — desired total wallet count
 *
 * Protected by DEBUG_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // 5min — 40 pages × 1.2s + import = ~60s, generous headroom

const BASE = "https://public-api.birdeye.so";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  if (!debugOk && !cronOk) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const target = Math.min(body.target || 500, 1000); // raised cap from 250 → 1000
  const minPnl = body.minPnl ?? 50000;               // quality floor — only wallets with $50k+ PnL

  const apiKey = process.env.BIRDEYE_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "BIRDEYE_API_KEY not set" }, { status: 500 });

  const headers = { "x-api-key": apiKey, "x-chain": "solana" };
  // Multi-dimensional pull: 5 windows × 5 pages × 3 sort orders = 75 fetches × 1.2s = ~90s
  // Different sort orders surface different wallets:
  //   - PnL desc:        top profit-makers
  //   - volume desc:     high-activity (whales, frequent traders)
  //   - trade desc:      consistency (many trades, not one-off luck)
  // 1Y window catches established legends that don't show up in shorter windows
  const windows = ["today", "yesterday", "1W", "1M", "1Y"];
  const sortOrders = ["PnL", "volume", "trade"];
  const pages = [0, 10, 20, 30, 40]; // top-50 per (window, sort) — 5 pages × 5 windows × 3 sorts = 75 fetches

  // Sequential fetch to respect rate limit
  const allCandidates: Record<string, any> = {};
  const fetchLog: any[] = [];

  for (const w of windows) {
    for (const sortBy of sortOrders) {
      for (const offset of pages) {
        try {
          const url = `${BASE}/trader/gainers-losers?type=${w}&sort_by=${sortBy}&sort_type=desc&offset=${offset}&limit=10`;
          const r = await fetch(url, { headers });
          const ok = r.ok;
          let n = 0;
          if (ok) {
            const json = await r.json();
            const items: any[] = json?.data?.items || [];
            n = items.length;
            for (const it of items) {
              if (!it.address) continue;
              const cur = allCandidates[it.address] || {
                address: it.address,
                pnl: 0,
                winRate: 0,
                tradeCount: 0,
                windows: new Set<string>(),
                sources: new Set<string>()
              };
              cur.pnl = Math.max(cur.pnl, it.pnl ?? it.PnL ?? 0);
              cur.winRate = Math.max(cur.winRate, it.winRate ?? 0);
              cur.tradeCount = Math.max(cur.tradeCount, it.tradeCount ?? it.numTrade ?? 0);
              cur.windows.add(w);
              cur.sources.add(`${w}:${sortBy}`);
              allCandidates[it.address] = cur;
            }
          }
          fetchLog.push({ w, sortBy, offset, ok, n });
        } catch (e) {
          fetchLog.push({ w, sortBy, offset, ok: false, n: 0 });
        }
        // 1.2s delay to respect Birdeye free tier
        await new Promise((res) => setTimeout(res, 1200));
      }
    }
  }

  const sb = adminClient();
  const { data: existing } = await sb.from("wallets").select("address");
  const existingSet = new Set((existing || []).map((w: any) => w.address));

  // Rank candidates: prefer wallets that appear across more sources + higher pnl
  // A wallet that shows up under PnL desc AND volume desc AND trade desc is way more
  // legit than one only on PnL desc — it's not a one-trade fluke.
  const ranked = Object.values(allCandidates)
    .map((c: any) => ({
      ...c,
      windows: Array.from(c.windows) as string[],
      sources: Array.from(c.sources) as string[],
      windowCount: c.windows.size,
      sourceCount: c.sources.size,
      // Cross-source presence is the strongest signal of quality
      score: c.sources.size * 50000 + c.windows.size * 10000 + Math.min(c.pnl, 1e7)
    }))
    .sort((a: any, b: any) => b.score - a.score);

  // Quality gate: must have at least $minPnl in PnL across the windows
  const toAdd = ranked
    .filter((c: any) => !existingSet.has(c.address))
    .filter((c: any) => c.pnl >= minPnl)
    .slice(0, target - existingSet.size);

  if (!toAdd.length) {
    return NextResponse.json({
      ok: true,
      imported: 0,
      reason: "Already at or above target",
      currentTotal: existingSet.size,
      target,
      uniqueCandidatesFound: ranked.length,
      fetchLog
    });
  }

  const rows = toAdd.map((c: any) => ({
    address: c.address,
    label: null,
    pnl_30d_usd: c.pnl,
    win_rate: c.winRate,
    trades_30d: c.tradeCount,
    rank: null,
    last_polled_at: null
  }));

  const { data: inserted, error } = await sb
    .from("wallets")
    .upsert(rows, { onConflict: "address", ignoreDuplicates: true })
    .select("address");

  if (error) {
    return NextResponse.json({ error: error.message, fetchLog }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    imported: inserted?.length ?? toAdd.length,
    previousTotal: existingSet.size,
    newTotal: existingSet.size + (inserted?.length ?? toAdd.length),
    target,
    uniqueCandidatesFound: ranked.length,
    sampleAdded: toAdd.slice(0, 5).map((c: any) => ({
      addr: c.address.slice(0, 12),
      pnl: Math.round(c.pnl),
      windows: c.windows,
      sourceCount: c.sourceCount
    })),
    fetchSummary: {
      successful: fetchLog.filter((f) => f.ok).length,
      failed: fetchLog.filter((f) => !f.ok).length,
      totalItems: fetchLog.reduce((s, f) => s + f.n, 0)
    }
  });
}
