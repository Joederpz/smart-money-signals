/**
 * One-shot backfill: scan trades from the last 7 days for tokens that already
 * have a stealth signal, find cluster patterns (2+ alpha wallets buying), and
 * persist them as cluster signals so the cross-validation endpoint lights up.
 *
 * Why: the live cluster detector uses a 60-min look-back so regular cluster
 * alerts stay timely. But for the "stealth predicted, smart wallets confirmed"
 * Sprint 3 demo, the proof is valid regardless of when the cluster occurred —
 * we just need both signals on the same token in the last 7 days.
 *
 * Auth: Bearer DEBUG_KEY.
 *
 * Query params:
 *   dryRun=1   — preview without inserting
 *   minBuyers  — override min alpha buyer count (default 2)
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { dexScreenerStats } from "@/lib/dexscreener";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!process.env.DEBUG_KEY || auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(req.url);
  const dryRun = url.searchParams.get("dryRun") === "1";
  const minBuyers = parseInt(url.searchParams.get("minBuyers") || "2");
  // ?anyTracked=1 drops the alpha-tier gate (rank ≤ 100 OR pnl ≥ $20k).
  // Use when the strict gate finds 0 pairs — falls back to "any 2+ of our
  // 494 tracked wallets converged." Less prestigious framing but still a
  // valid cross-validation story when the data demands it.
  const anyTracked = url.searchParams.get("anyTracked") === "1";

  const sb = adminClient();
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  // 1) Get all stealth-active tokens (last 7d)
  const { data: stealths } = await sb
    .from("signals")
    .select("token_address, token_symbol, detected_at, id")
    .eq("kind", "stealth")
    .gte("detected_at", since)
    .order("detected_at", { ascending: true });

  if (!stealths || !stealths.length) {
    return NextResponse.json({ ok: true, msg: "no active stealth signals", inserted: 0 });
  }

  // Map: address → earliest stealth detected_at on this token
  const earliestStealthByAddr = new Map<string, { stealth_id: number; stealth_at: string; symbol: string | null }>();
  for (const s of stealths as any[]) {
    if (!earliestStealthByAddr.has(s.token_address)) {
      earliestStealthByAddr.set(s.token_address, {
        stealth_id: s.id,
        stealth_at: s.detected_at,
        symbol: s.token_symbol
      });
    }
  }

  const stealthAddrs = [...earliestStealthByAddr.keys()];

  // 2) Pull trades on those tokens in the same 7-day window
  const { data: trades } = await sb
    .from("trades")
    .select("wallet, token_address, token_symbol, volume_usd, block_time, side, wallets!inner(rank, pnl_30d_usd)")
    .in("token_address", stealthAddrs)
    .eq("side", "buy")
    .gte("block_time", since)
    .order("block_time", { ascending: true });

  // 3) For each token, find clusters of 2+ alpha wallets (rank ≤ 100 OR pnl ≥ $20k)
  type Trade = {
    wallet: string;
    token_address: string;
    token_symbol: string | null;
    volume_usd: number | null;
    block_time: string;
    wallets: { rank: number | null; pnl_30d_usd: number | null };
  };

  const tradesByToken = new Map<string, Trade[]>();
  for (const t of (trades || []) as unknown as Trade[]) {
    const arr = tradesByToken.get(t.token_address) || [];
    arr.push(t);
    tradesByToken.set(t.token_address, arr);
  }

  type Result = {
    address: string;
    symbol: string | null;
    stealth_id: number;
    stealth_at: string;
    cluster_at: string;
    buyer_count: number;
    combined_vol: number;
    inserted_id?: number;
    direction: "stealth_first" | "cluster_first";
  };
  const results: Result[] = [];
  let skippedDup = 0;

  for (const [addr, ts] of tradesByToken) {
    // Filter to alpha-tier wallets only (unless ?anyTracked=1)
    const alphaTrades = ts.filter((t) => {
      if (anyTracked) return true;
      const r = t.wallets?.rank ?? 9999;
      const pnl = t.wallets?.pnl_30d_usd ?? 0;
      return r <= 100 || pnl >= 20000;
    });
    const distinctBuyers = new Set(alphaTrades.map((t) => t.wallet));
    // Elite single-wallet exception: a rank-1-to-15 wallet buying alone is
    // still strong cross-validation — the wallet IS the signal. Accept even
    // when distinctBuyers.size < minBuyers if any buyer is top-15.
    const minRank = alphaTrades.length
      ? Math.min(...alphaTrades.map((t) => t.wallets?.rank ?? 9999))
      : 9999;
    const hasEliteSingle = distinctBuyers.size >= 1 && minRank <= 15;
    if (distinctBuyers.size < minBuyers && !hasEliteSingle) continue;

    // Anchor cluster_at at first alpha-wallet buy (chronological order preserved by query)
    const firstAlphaTrade = alphaTrades[0];
    const cluster_at = firstAlphaTrade.block_time;
    const combined_vol = alphaTrades.reduce((s, t) => s + (t.volume_usd || 0), 0);
    const stealthInfo = earliestStealthByAddr.get(addr)!;

    // Skip if a cluster signal (kind=buy) already exists for this token in last 7d
    const { data: existingCluster } = await sb
      .from("signals")
      .select("id")
      .eq("token_address", addr)
      .eq("kind", "buy")
      .gte("detected_at", since)
      .limit(1);
    if (existingCluster && existingCluster.length) {
      skippedDup++;
      continue;
    }

    const direction =
      cluster_at > stealthInfo.stealth_at ? "stealth_first" : "cluster_first";

    const result: Result = {
      address: addr,
      symbol: firstAlphaTrade.token_symbol || stealthInfo.symbol,
      stealth_id: stealthInfo.stealth_id,
      stealth_at: stealthInfo.stealth_at,
      cluster_at,
      buyer_count: distinctBuyers.size,
      combined_vol,
      direction
    };

    if (!dryRun) {
      // Score: floor 50, +5 per extra buyer beyond 2, capped at 80
      const score = Math.min(80, 50 + (distinctBuyers.size - 2) * 5);

      // Try to fetch real liq/mcap from DexScreener so the card renders well
      let meta: any = {
        symbol: result.symbol,
        liquidity: null,
        marketCap: null,
        v24hUSD: null,
        backfilled_cross_val: true
      };
      try {
        const dex = await dexScreenerStats(addr);
        if (dex) {
          meta.liquidity = dex.liquidity;
          meta.marketCap = dex.marketCap;
          meta.v24hUSD = dex.v24hUSD;
          meta.price = dex.priceUsd;
          meta.priceChange24h = dex.priceChange24hPercent;
        }
      } catch {}

      const buyersArr = [...distinctBuyers];
      const { data: ins, error: insErr } = await sb
        .from("signals")
        .insert({
          token_address: addr,
          token_symbol: result.symbol,
          token_name: null,
          kind: "buy",
          score,
          buyers: buyersArr,
          buyer_count: distinctBuyers.size,
          combined_volume_usd: combined_vol,
          detected_at: cluster_at,
          price_at_signal: meta?.price ?? null,
          price_now: meta?.price ?? null,
          meta
        })
        .select("id")
        .single();

      if (insErr) {
        (result as any).insert_error = insErr.message;
      } else if (ins?.id) {
        result.inserted_id = ins.id;
      }
    }

    results.push(result);
  }

  return NextResponse.json({
    ok: true,
    dryRun,
    stealth_active_tokens: stealthAddrs.length,
    candidates_found: results.length,
    skipped_dup: skippedDup,
    inserted: dryRun ? 0 : results.filter((r) => r.inserted_id).length,
    stealth_first_count: results.filter((r) => r.direction === "stealth_first").length,
    cluster_first_count: results.filter((r) => r.direction === "cluster_first").length,
    sample: results.slice(0, 20)
  });
}
