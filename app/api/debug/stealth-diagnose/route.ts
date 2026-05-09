/**
 * Diagnostic: for each token in the holder_snapshots pool, fetch current
 * Birdeye state and report exactly why each is/isn't qualifying for stealth.
 * Sorted by closeness-to-fire so we can see if any is within striking distance.
 *
 * Auth: Bearer DEBUG_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { safeTokenOverview, liveHolderCount } from "@/lib/birdeye";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

const DELAY_MS = 200; // Birdeye 5-min cache means most calls hit cache, fast
const BATCH_SIZE = 8; // parallel batches to fit 90s timeout with 100+ tokens
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!process.env.DEBUG_KEY || auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();
  const { data } = await sb.from("app_state").select("value").eq("key", "holder_snapshots").maybeSingle();
  const snaps = (data?.value as Record<string, any>) || {};

  // Match live detector values (lib/signals.ts hardcoded for cold-start)
  const STEALTH_GROWTH = 2;
  const STEALTH_PRICE_CEIL = 30;
  const STEALTH_PRICE_FLOOR = -15;
  const STEALTH_MIN_LIQ = 0;
  const STEALTH_MIN_MCAP = 10000;
  const MIN_AGE_MIN = 5;

  // Skip tokens with cluster signal in last 6h
  const cutoff = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const { data: recent } = await sb
    .from("signals")
    .select("token_address")
    .eq("kind", "buy")
    .gte("detected_at", cutoff)
    .gte("buyer_count", 2);
  const recentClusters = new Set((recent || []).map((r: any) => r.token_address));

  const results: any[] = [];
  const entries = Object.entries(snaps);
  const url = new URL(req.url);
  const limit = parseInt(url.searchParams.get("limit") || "120");
  const sliced = entries.slice(0, limit);

  // Process in parallel batches — Birdeye's 5-min cache means most calls hit
  // cache and complete instantly. Sequential 600ms × 300 tokens = 180s (timeout).
  // Parallel batches × 200ms = ~10-30s for full pool.
  const out: any[] = [];
  for (let i = 0; i < sliced.length; i += BATCH_SIZE) {
    const batch = sliced.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map(async ([addr, snap]: any) => {
        const ageMin = (Date.now() - new Date(snap.ts).getTime()) / 60000;
        const blockedByCluster = recentClusters.has(addr);

        let meta: any = null;
        let fetchErr: string | null = null;
        let heliusHolders: number | null = null;
        try {
          meta = await safeTokenOverview(addr);
        } catch (e: any) {
          fetchErr = e.message;
        }
        // If Birdeye doesn't have holder data, try Helius (matches detector)
        if (!meta?.holder) {
          heliusHolders = await liveHolderCount(addr);
        }
        return { addr, snap, ageMin, blockedByCluster, meta, fetchErr, heliusHolders };
      })
    );
    out.push(...batchResults);
    if (i + BATCH_SIZE < sliced.length) await sleep(DELAY_MS);
  }

  for (const item of out) {
    const { addr, snap, ageMin, blockedByCluster, meta, fetchErr, heliusHolders } = item;

    // Same fallback as the detector — Birdeye holder, then Helius.
    const currentHolders = (typeof meta?.holder === "number" && meta.holder > 0)
      ? meta.holder
      : heliusHolders;
    const growth =
      currentHolders && snap.holders ? ((currentHolders - snap.holders) / snap.holders) * 100 : null;
    const liq = meta?.liquidity ?? null;
    const mcap = meta?.marketCap ?? null;
    const price24h = meta?.priceChange24hPercent ?? null;

    const reasons: string[] = [];
    if (blockedByCluster) reasons.push("cluster<6h");
    if (ageMin < MIN_AGE_MIN) reasons.push(`age=${ageMin.toFixed(0)}min<${MIN_AGE_MIN}`);
    if (growth == null) reasons.push("no-current-holder");
    else if (growth < STEALTH_GROWTH) reasons.push(`growth=${growth.toFixed(2)}%<${STEALTH_GROWTH}`);
    if (price24h == null) {
      // skip
    } else if (price24h > STEALTH_PRICE_CEIL) reasons.push(`pumped+${price24h.toFixed(0)}%>+${STEALTH_PRICE_CEIL}`);
    else if (price24h < STEALTH_PRICE_FLOOR) reasons.push(`crashed${price24h.toFixed(0)}%<${STEALTH_PRICE_FLOOR}`);
    if (liq != null && liq < STEALTH_MIN_LIQ) reasons.push(`liq=$${liq.toFixed(0)}<$${STEALTH_MIN_LIQ}`);
    if (mcap != null && mcap < STEALTH_MIN_MCAP) reasons.push(`mcap=$${mcap.toFixed(0)}<$${STEALTH_MIN_MCAP}`);

    // distance score: how close to firing? lower = closer. inf if disqualified by hard gate.
    let distance = Infinity;
    if (!blockedByCluster && ageMin >= MIN_AGE_MIN && growth != null) {
      distance = Math.max(0, STEALTH_GROWTH - growth);
      // Penalize price gate failures
      if (price24h != null && price24h > STEALTH_PRICE_CEIL) distance += 100;
      if (liq != null && liq < STEALTH_MIN_LIQ) distance += 100;
      if (mcap != null && mcap < STEALTH_MIN_MCAP) distance += 100;
    }

    results.push({
      symbol: snap.symbol || addr.slice(0, 8),
      addr: addr.slice(0, 12),
      ageMin: Math.round(ageMin),
      old: snap.holders,
      now: currentHolders,
      growth: growth?.toFixed(2),
      liq: liq?.toFixed(0),
      mcap: mcap?.toFixed(0),
      p24: price24h?.toFixed(1),
      reasons: reasons.length ? reasons : ["WOULD FIRE"],
      distance: distance === Infinity ? null : distance.toFixed(2),
      fetchErr
    });
  }

  results.sort((a, b) => (parseFloat(a.distance ?? "9999") - parseFloat(b.distance ?? "9999")));

  return NextResponse.json({
    ok: true,
    pool_size: results.length,
    would_fire: results.filter((r) => r.reasons[0] === "WOULD FIRE").length,
    results
  });
}
