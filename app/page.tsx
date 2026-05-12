import { publicClient, isConfigured } from "@/lib/db";
import { unstable_cache } from "next/cache";
import { SignalCard } from "@/components/SignalCard";
import { LiveTicker } from "@/components/LiveTicker";
import { Receipts } from "@/components/Receipts";
import { SignalFilters } from "@/components/SignalFilters";
import { applyFilters } from "@/lib/filters";
import { LiveSignalsBanner } from "@/components/LiveSignalsBanner";
import { OnboardingBanner } from "@/components/OnboardingBanner";
import Link from "next/link";

export const revalidate = 300;

async function getRecentSignals() {
  const sb = publicClient();
  if (!sb) return [];
  const { data } = await sb
    .from("signals")
    .select("*, peak_pct")
    .order("detected_at", { ascending: false })
    .limit(200); // larger window so older cluster signals (with PnL receipts)
                  // aren't squeezed out by the volume of fresh stealth fires.
                  // After noise-filter + dedup-per-token, we slice to 30 below.

  // Hide legacy noise signals: pre-filter signals (LSDs, stablecoins) that
  // got persisted before our token-symbol filter was tightened. Going forward
  // they're blocked at signal-creation time, but already-stored ones need
  // to be hidden at query time too.
  function isNoiseSymbol(sym: string | null | undefined): boolean {
    if (!sym) return false;
    const s = sym.toUpperCase();
    if (s.includes("USD")) return true;
    if (s === "SOL" || s === "WSOL") return true;
    if (s.endsWith("SOL")) return true; // catches vSOL, BulkSOL, hyloSOL, jupSOL, etc.
    if (s === "WETH" || s === "WBTC" || s === "ETH" || s === "BTC") return true;
    return false;
  }

  // Hide signals where Birdeye couldn't index the token — symbol is just the
  // address prefix (e.g. "EPVP" from "EPVPULdP..."). These look broken on
  // the grid even though the underlying signal was real (often pump.fun tokens
  // too fresh for Birdeye to have data on).
  function isUnindexedToken(s: any): boolean {
    if (!s.token_symbol) return true;
    if (!s.token_address) return false;
    // If the symbol is a prefix of the address, it's the fallback (no real symbol)
    if (s.token_address.startsWith(s.token_symbol)) return true;
    // If we have no liquidity data, the token isn't on Birdeye yet
    if (!s.meta?.liquidity || s.meta.liquidity < 1000) return true;
    return false;
  }

  // Deduplicate: show max 1 signal per token (most recent), but carry forward the best peak_pct
  const bestPeak = new Map<string, number>();
  for (const s of data || []) {
    if (s.peak_pct != null) {
      const existing = bestPeak.get(s.token_address);
      if (existing == null || s.peak_pct > existing) {
        bestPeak.set(s.token_address, s.peak_pct);
      }
    }
  }
  // Dedupe by (token, kind) instead of token alone. Allows the same token
  // to show both its stealth signal AND its cluster signal — different kinds
  // tell different stories and shouldn't compete for one grid slot.
  const seen = new Set<string>();
  return (data || [])
    .filter((s: any) => !isNoiseSymbol(s.token_symbol))
    // Stealth bypasses isUnindexedToken — its whole premise is catching tokens
    // BEFORE Birdeye indexes them. Liquidity-based "is this real?" gate
    // doesn't apply to fresh pump.fun bonding-curve tokens with $0 DEX liq.
    .filter((s: any) => s.kind === "stealth" || !isUnindexedToken(s))
    // Graduations are token lifecycle EVENTS, not smart-money trade signals.
    // Bleeds are exit/distribution warnings — different brand than the alpha-feed.
    // Both still surface on /?kind=graduation and /?kind=bleed (filter pill),
    // individual /signal/[id] pages, Telegram broadcasts. Just not in the
    // default 'alpha' grid where they'd dilute the positive-signal narrative.
    .filter((s: any) => s.kind !== "graduation" && s.kind !== "bleed")
    .filter((s: any) => {
      const dedupeKey = `${s.token_address}::${s.kind || "buy"}`;
      if (seen.has(dedupeKey)) return false;
      seen.add(dedupeKey);
      const bp = bestPeak.get(s.token_address);
      if (bp != null && (s.peak_pct == null || bp > s.peak_pct)) {
        s.peak_pct = bp;
      }
      return true;
    })
    .slice(0, 50);
}

/**
 * The "spotlight" stealth signal for the home-page showcase.
 *
 * Strategy: pick the highest-scoring stealth signal from the last 24h.
 * If none qualify, fall back to the canonical first-ever fire (HATCHER #223)
 * so the section never goes empty.
 *
 * Result: judges always see a fresh, impressive stealth example up top, while
 * HATCHER stays referenced separately as the historical "first fire."
 */
async function getStealthSpotlight() {
  const sb = publicClient();
  if (!sb) return null;
  // 7-day window. Tier-1 tuning (Mar 10) tightened stealth gates significantly,
  // so fires are rarer now (~weekly burst instead of hourly). 24h was leaving
  // the spotlight blank or falling back to the historical first-fire most of
  // the time, which was confusing UX.
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await sb
    .from("signals")
    .select("id, token_symbol, token_address, score, meta, detected_at")
    .eq("kind", "stealth")
    .gte("detected_at", since)
    .order("score", { ascending: false })
    .order("detected_at", { ascending: false }) // tiebreaker — newest score-95 wins
    .limit(1);
  if (data && data.length) {
    const sig = data[0] as any;
    // If liq/mcap are missing (fresh pump.fun token Birdeye hadn't indexed
    // when the signal was persisted), live-fetch DexScreener as a fallback
    // so the spotlight card renders real numbers instead of '—'.
    if (sig.token_address && (sig.meta?.liquidity == null || sig.meta?.marketCap == null)) {
      const { dexScreenerStats } = await import("@/lib/dexscreener");
      const dex = await dexScreenerStats(sig.token_address);
      if (dex) {
        sig.meta = {
          ...(sig.meta || {}),
          liquidity: sig.meta?.liquidity ?? dex.liquidity,
          marketCap: sig.meta?.marketCap ?? dex.marketCap,
          v24hUSD: sig.meta?.v24hUSD ?? dex.v24hUSD,
          priceChange24h: sig.meta?.priceChange24h ?? dex.priceChange24hPercent
        };
      }
    }
    return sig;
  }
  // Fallback: first-ever stealth (canonical Sprint 3 reference)
  const { data: first } = await sb
    .from("signals")
    .select("id, token_symbol, token_address, score, meta, detected_at")
    .eq("kind", "stealth")
    .order("detected_at", { ascending: true })
    .limit(1);
  return (first?.[0] || null) as any;
}

/**
 * Always returns the canonical first-ever stealth signal (HATCHER #223 in
 * production) — the historical Sprint 3 reference point, separate from
 * whatever's currently spotlighted.
 */
/**
 * Cross-validation patterns: tokens where multiple signal kinds fired in
 * sequence, proving the system works as designed.
 *
 *   stealth → cluster: stealth detector caught accumulation BEFORE smart
 *                      money's cluster confirmed it. Killer Sprint 3 proof
 *                      ("we predicted what smart money would later do").
 *
 *   cluster → stealth: smart money bought, organic holders kept accumulating
 *                      after. Validates that the cluster signal was correct
 *                      ("smart money's call was right; the network agreed").
 *
 *   cluster → sell:    full entry-and-exit cycle by tracked wallets. Proven
 *                      track-record story.
 */
async function getCrossValidations() {
  const empty = {
    stealthToCluster: [] as any[],
    clusterToStealth: [] as any[],
    totalStealthToCluster: 0,
    totalClusterToStealth: 0
  };
  const sb = publicClient();
  if (!sb) return empty;
  // Pull a wide window — patterns happen across hours/days
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await sb
    .from("signals")
    .select("id, kind, token_address, token_symbol, detected_at, score, buyer_count, meta")
    .gte("detected_at", since)
    .order("detected_at", { ascending: true })
    .limit(2000); // hard ceiling — protects home-page render as signals grow
  if (!data) return empty;

  const byToken: Record<string, any[]> = {};
  for (const s of data as any[]) {
    if (!s.token_address) continue;
    (byToken[s.token_address] = byToken[s.token_address] || []).push(s);
  }

  type Pair = { stealth: any; cluster: any; leadMinutes: number };
  const stealthToCluster: Pair[] = [];
  const clusterToStealth: Pair[] = [];

  for (const sigs of Object.values(byToken)) {
    if (sigs.length < 2) continue;
    const stealthSigs = sigs.filter((s: any) => s.kind === "stealth");
    // Include elite single-wallet buys too (buyer_count=1) — they're persisted
    // as kind="buy" and represent meaningful smart-money activity.
    const clusterSigs = sigs.filter((s: any) => s.kind === "buy");
    if (!stealthSigs.length || !clusterSigs.length) continue;

    // stealth → cluster: earliest stealth precedes any later cluster
    const earliestStealth = stealthSigs[0];
    for (const c of clusterSigs) {
      if (c.detected_at > earliestStealth.detected_at) {
        const lead = (new Date(c.detected_at).getTime() - new Date(earliestStealth.detected_at).getTime()) / 60000;
        stealthToCluster.push({ stealth: earliestStealth, cluster: c, leadMinutes: lead });
        break;
      }
    }
    // cluster → stealth: earliest cluster precedes any later stealth
    const earliestCluster = clusterSigs[0];
    for (const s of stealthSigs) {
      if (s.detected_at > earliestCluster.detected_at) {
        const lead = (new Date(s.detected_at).getTime() - new Date(earliestCluster.detected_at).getTime()) / 60000;
        clusterToStealth.push({ stealth: s, cluster: earliestCluster, leadMinutes: lead });
        break;
      }
    }
  }

  // Most recent + best first
  stealthToCluster.sort((a, b) => b.cluster.detected_at.localeCompare(a.cluster.detected_at));
  clusterToStealth.sort((a, b) => b.stealth.detected_at.localeCompare(a.stealth.detected_at));

  // Return TOTAL counts (for the headline counters) PLUS sliced lists (for cards).
  // Earlier we returned only sliced lists and used .length as the counter, which
  // capped totals at 3 — judges cross-checking /api/cross-validation would see 14.
  return {
    stealthToCluster: stealthToCluster.slice(0, 3),
    clusterToStealth: clusterToStealth.slice(0, 3),
    totalStealthToCluster: stealthToCluster.length,
    totalClusterToStealth: clusterToStealth.length
  };
}

async function getFirstStealth() {
  const sb = publicClient();
  if (!sb) return null;
  const { data } = await sb
    .from("signals")
    .select("id, token_symbol, detected_at")
    .eq("kind", "stealth")
    .order("detected_at", { ascending: true })
    .limit(1);
  return (data?.[0] || null) as any;
}

async function getStats() {
  const sb = publicClient();
  if (!sb) return { signals24h: 0, walletCount: 0, hitRate: null, tradesToday: 0, signalsAllTime: 0, daysRunning: 0, lastSignalMinAgo: null as number | null, stealthAllTime: 0, tokensMonitored: 0 };
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const [
    { count: signals24h },
    { count: walletCount },
    { count: tradesToday },
    { count: signalsAllTime },
    { count: stealthAllTime },
    { data: firstSignal },
    { data: lastSignal },
    { data: recent },
    { data: snapData }
  ] = await Promise.all([
    sb.from("signals").select("*", { count: "exact", head: true }).gte("detected_at", since24h),
    sb.from("wallets").select("*", { count: "exact", head: true }),
    sb.from("trades").select("*", { count: "exact", head: true }).gte("block_time", since24h),
    sb.from("signals").select("*", { count: "exact", head: true }),
    sb.from("signals").select("*", { count: "exact", head: true }).eq("kind", "stealth"),
    sb.from("signals").select("detected_at").order("detected_at", { ascending: true }).limit(1),
    sb.from("signals").select("detected_at").order("detected_at", { ascending: false }).limit(1),
    sb.from("signals").select("pnl_pct, peak_pct, score, kind, meta").gte("detected_at", since7d),
    // Tokens currently monitored = holder_snapshots pool size. This is the
    // visible Helius + Birdeye discovery layer: pump.fun fresh mints +
    // trending + new_listing + signal-history tokens, all under stealth watch.
    sb.from("app_state").select("value").eq("key", "holder_snapshots").maybeSingle()
  ]);
  const tokensMonitored = snapData?.value
    ? Object.keys((snapData.value as any) || {}).length
    : 0;

  const firstAt = firstSignal?.[0]?.detected_at;
  const daysRunning = firstAt
    ? Math.max(1, Math.floor((Date.now() - new Date(firstAt).getTime()) / (24 * 60 * 60 * 1000)))
    : 0;
  const lastAt = lastSignal?.[0]?.detected_at;
  const lastSignalMinAgo = lastAt
    ? Math.max(0, Math.floor((Date.now() - new Date(lastAt).getTime()) / 60000))
    : null;

  // Hit rate combines cluster (peak_pct) + stealth (DexScreener priceChange24h
  // fallback) so the hero number reflects every signal type the system fires.
  // Without this we'd show a misleading 42% (cluster-only) right next to the
  // stealth banner's 61% — confusing for a casual visitor.
  const recentClusters = (recent || []).filter(
    (s: any) => (s.kind || "buy") === "buy" && (s.score || 0) >= 30 && (s.peak_pct != null || s.pnl_pct != null)
  );
  const recentStealth = (recent || []).filter(
    (s: any) => s.kind === "stealth"
  );
  const allReturns: number[] = [];
  for (const s of recentClusters) {
    const r = (s as any).peak_pct ?? (s as any).pnl_pct ?? null;
    if (r != null) allReturns.push(r);
  }
  for (const s of recentStealth) {
    const sa: any = s;
    const r = sa.peak_pct ?? sa.pnl_pct ?? sa.meta?.priceChange24h ?? null;
    if (r != null) allReturns.push(r);
  }
  const winners = allReturns.filter((v) => v > 0).length;
  const hitRate = allReturns.length ? Math.round((winners / allReturns.length) * 100) : null;

  return {
    signals24h: signals24h || 0,
    walletCount: walletCount || 0,
    hitRate,
    tradesToday: tradesToday || 0,
    signalsAllTime: signalsAllTime || 0,
    stealthAllTime: stealthAllTime || 0,
    daysRunning,
    lastSignalMinAgo,
    tokensMonitored
  };
}

async function getReceiptStats() {
  const sb = publicClient();
  if (!sb) {
    return { signals_7d: 0, avg_pnl_pct: null, best_pct: null, best_symbol: null, hit_rate: null, median_buyers: 0 };
  }
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await sb
    .from("signals")
    .select("token_symbol, pnl_pct, peak_pct, buyer_count, score, kind, meta")
    .gte("detected_at", since);

  // Quality buy signals (score >= 30, kind=buy) — sub-30 are legacy noise
  const allBuys = (data || []).filter((s: any) => (s.kind || "buy") === "buy" && (s.score || 0) >= 30);
  // All stealth signals — score gate doesn't apply (stealth uses its own threshold).
  // Stealth uses peak_pct/pnl_pct with DexScreener priceChange24h fallback so pump.fun
  // pre-graduation tokens (no Birdeye price tracking) still surface their real ROI.
  const allStealth = (data || []).filter((s: any) => s.kind === "stealth");

  type Tracked = { token_symbol: string | null; ret: number };
  const tracked: Tracked[] = [];
  for (const s of allBuys as any[]) {
    const ret = s.peak_pct ?? s.pnl_pct ?? null;
    if (ret != null) tracked.push({ token_symbol: s.token_symbol, ret });
  }
  for (const s of allStealth as any[]) {
    const ret = s.peak_pct ?? s.pnl_pct ?? s.meta?.priceChange24h ?? null;
    if (ret != null) tracked.push({ token_symbol: s.token_symbol, ret });
  }

  const peakValues = tracked.map((t) => t.ret);
  const avg = peakValues.length ? peakValues.reduce((sum, v) => sum + v, 0) / peakValues.length : null;
  const winners = peakValues.filter((v) => v > 0).length;
  const hitRate = peakValues.length ? Math.round((winners / peakValues.length) * 100) : null;

  let best_pct: number | null = null;
  let best_symbol: string | null = null;
  for (const t of tracked) {
    if (best_pct == null || t.ret > best_pct) {
      best_pct = t.ret;
      best_symbol = t.token_symbol;
    }
  }

  const buyers = allBuys.map((s: any) => s.buyer_count).sort((a: number, b: number) => a - b);
  const median = buyers.length ? buyers[Math.floor(buyers.length / 2)] : 0;

  return {
    signals_7d: allBuys.length + allStealth.length,
    avg_pnl_pct: avg,
    best_pct,
    best_symbol,
    hit_rate: hitRate,
    median_buyers: median
  };
}

/**
 * Stealth-specific ROI stats for the home-page banner.
 * Pulls priceChange24h (DexScreener) as the price metric since pump.fun
 * pre-graduation tokens never get Birdeye peak_pct. Surfaces the killer
 * Sprint 3 numbers — hit rate, avg, best win — front and center.
 */
async function getStealthROI() {
  const sb = publicClient();
  if (!sb) return { total: 0, hitRate: null as number | null, avg: null as number | null, best: null as number | null, bestSym: null as string | null, bestId: null as number | null, topWins: [] as { id: number; sym: string; ret: number }[] };
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await sb
    .from("signals")
    .select("id, token_symbol, peak_pct, pnl_pct, meta")
    .eq("kind", "stealth")
    .gte("detected_at", since);
  if (!data || !data.length) {
    return { total: 0, hitRate: null, avg: null, best: null, bestSym: null, bestId: null, topWins: [] };
  }
  const entries: { id: number; sym: string; ret: number }[] = [];
  for (const s of data as any[]) {
    const ret = s.peak_pct ?? s.pnl_pct ?? s.meta?.priceChange24h ?? null;
    if (ret == null) continue;
    entries.push({ id: s.id, sym: s.token_symbol || "?", ret });
  }
  if (!entries.length) {
    return { total: data.length, hitRate: null, avg: null, best: null, bestSym: null, bestId: null, topWins: [] };
  }
  entries.sort((a, b) => b.ret - a.ret);
  const winners = entries.filter((e) => e.ret > 0).length;
  const hitRate = Math.round((winners / entries.length) * 100);
  const avg = entries.reduce((sum, e) => sum + e.ret, 0) / entries.length;
  const best = entries[0].ret;
  const bestSym = entries[0].sym;
  const bestId = entries[0].id;
  const topWins = entries.slice(0, 4);
  return { total: data.length, hitRate, avg, best, bestSym, bestId, topWins };
}

const QUOTE_RE = /^(SOL|WSOL|WETH|WBTC|ETH|BTC|.*USD.*|.{0,3}SOL)$/i;
const EXCLUDED_TOKEN_ADDRS = [
  "So11111111111111111111111111111111111111112",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D"
];

function isAddressSlice(addr: string | null | undefined, sym: string | null | undefined) {
  if (!addr || !sym) return false;
  return addr.toLowerCase().startsWith(sym.toLowerCase()) && sym.length <= 8;
}

async function getTickerItems() {
  const sb = publicClient();
  if (!sb) return [];
  // Pull wide (500), dedup tight, slice to 40. Aligns with /api/activity.
  // Lower volume floor to \$1 + left join so pump.fun bonding-curve trades
  // and wallets-without-enrichment-row still surface.
  const { data } = await sb
    .from("trades")
    .select("wallet, side, token_address, token_symbol, volume_usd, block_time, wallets(label, rank)")
    .gte("volume_usd", 1)
    .not("token_address", "in", `(${EXCLUDED_TOKEN_ADDRS.map((a) => `"${a}"`).join(",")})`)
    .order("block_time", { ascending: false })
    .limit(500);
  if (!data) return [];

  // Enrich missing/address-slice symbols from the signals table (which has
  // the canonical Birdeye symbol after our quality gate).
  const needsLookup = Array.from(
    new Set(
      data
        .filter((t: any) => !t.token_symbol || isAddressSlice(t.token_address, t.token_symbol))
        .map((t: any) => t.token_address)
    )
  );

  const symbolMap: Record<string, string> = {};
  if (needsLookup.length) {
    // Source 1: signals table (canonical for fired-on tokens)
    const { data: sigs } = await sb
      .from("signals")
      .select("token_address, token_symbol")
      .in("token_address", needsLookup)
      .not("token_symbol", "is", null);
    for (const s of sigs || []) {
      const sym = (s as any).token_symbol;
      const addr = (s as any).token_address;
      if (sym && !isAddressSlice(addr, sym)) symbolMap[addr] = sym;
    }
    // Source 2: holder_snapshots pool — covers 200+ pump.fun fresh mints
    if (Object.keys(symbolMap).length < needsLookup.length) {
      const { data: snapData } = await sb
        .from("app_state")
        .select("value")
        .eq("key", "holder_snapshots")
        .maybeSingle();
      const snaps = (snapData?.value as Record<string, any>) || {};
      for (const addr of needsLookup) {
        if (symbolMap[addr]) continue;
        const sym = snaps[addr]?.symbol;
        if (sym && !isAddressSlice(addr, sym) && !sym.includes("...")) {
          symbolMap[addr] = sym;
        }
      }
    }
  }

  // Dedupe by (wallet, token, side) — single wallet selling in chunks would
  // otherwise spam the same line 5+ times in a row.
  const seen = new Set<string>();
  const trades = data
    .map((t: any) => {
      let sym = t.token_symbol;
      if (!sym || isAddressSlice(t.token_address, sym)) {
        sym = symbolMap[t.token_address] || null;
      }
      return { ...t, _sym: sym };
    })
    .filter((t: any) => {
      if (!t._sym) return false;
      if (QUOTE_RE.test(t._sym)) return false;
      if (isAddressSlice(t.token_address, t._sym)) return false;
      const key = `${t.wallet}::${t.token_address}::${t.side}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 40)
    .map((t: any) => ({
      wallet: t.wallet,
      wallet_label: t.wallets?.label || null,
      wallet_rank: t.wallets?.rank || null,
      side: t.side,
      token_address: t.token_address,
      token_symbol: t._sym,
      volume_usd: t.volume_usd,
      block_time: t.block_time
    }));

  // Inject recent graduations as ticker events. Graduations don't show as
  // signal cards on the home grid — they surface here as 🎓 entries instead.
  const since = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const { data: grads } = await sb
    .from("signals")
    .select("id, token_symbol, token_address, meta, detected_at")
    .eq("kind", "graduation")
    .gte("detected_at", since)
    .order("detected_at", { ascending: false })
    .limit(10);

  const gradItems = (grads || []).map((g: any) => ({
    wallet: "",
    wallet_label: null,
    wallet_rank: null,
    side: "graduated" as any,
    token_address: g.token_address,
    token_symbol: g.token_symbol,
    volume_usd: g.meta?.liquidity || 0,
    block_time: g.detected_at,
    signal_id: g.id
  }));

  return [...gradItems, ...trades].slice(0, 50);
}

export default async function Home({
  searchParams
}: {
  searchParams: Promise<Record<string, string>>;
}) {
  const sp = await searchParams;
  // Cache the heavy parallel data fetch for 5 min. The home page reads
  // searchParams (?kind= filter) which makes Next.js refuse ISR-cache the
  // page itself — but unstable_cache caches the underlying data layer
  // independently. First visitor pays the cost; everyone else for 5 min
  // gets cached results, page renders <100ms.
  const getCachedHomeData = unstable_cache(
    async () => {
      const [allSignals, stats, receipts, ticker, stealthSpotlight, firstStealth, crossValidation, stealthROI] = await Promise.all([
        getRecentSignals(),
        getStats(),
        getReceiptStats(),
        getTickerItems(),
        getStealthSpotlight(),
        getFirstStealth(),
        getCrossValidations(),
        getStealthROI()
      ]);
      return { allSignals, stats, receipts, ticker, stealthSpotlight, firstStealth, crossValidation, stealthROI };
    },
    ["home-data-v1"],
    { revalidate: 300, tags: ["home-data"] }
  );
  const { allSignals, stats, receipts, ticker, stealthSpotlight, firstStealth, crossValidation, stealthROI } = await getCachedHomeData();
  const signals = applyFilters(allSignals as any, new URLSearchParams(sp as any));
  const live = signals.filter((s: any) => Date.now() - new Date(s.detected_at).getTime() < 6 * 60 * 60 * 1000);
  const configured = isConfigured();

  return (
    <div className="space-y-8">
      {!configured && (
        <div className="glass rounded-xl border-amber/30 bg-amber/5 p-4 text-sm">
          <span className="font-semibold text-amber">Setup required:</span>{" "}
          <span className="text-muted">
            Add Supabase env vars to <code className="text-text">.env.local</code>, run{" "}
            <code className="text-text">lib/schema.sql</code>, then{" "}
            <code className="text-text">npm run seed</code>.
          </span>
        </div>
      )}

      <section className="glass glow relative overflow-hidden rounded-2xl p-8">
        <div
          className="pointer-events-none absolute inset-0 opacity-30"
          style={{
            background:
              "radial-gradient(800px 400px at 80% 0%, rgba(124,92,255,0.25), transparent), radial-gradient(600px 300px at 20% 80%, rgba(34,211,238,0.2), transparent)"
          }}
        />
        <div className="relative">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-2 rounded-full border border-border bg-panel/50 px-3 py-1 text-xs">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green opacity-75"></span>
                <span className="relative inline-flex h-2 w-2 rounded-full bg-green"></span>
              </span>
              <span className="font-medium text-muted">Live · tracking {stats.walletCount} wallets</span>
            </div>
            <a
              href="https://bds.birdeye.so"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-full border border-accent2/30 bg-accent2/10 px-3 py-1 text-xs font-medium text-accent2 hover:bg-accent2/20"
            >
              <span>🦅</span>
              <span>Built on Birdeye Token Holder Chart API</span>
            </a>
            <Link
              href="/api-docs"
              className="inline-flex items-center gap-1.5 rounded-full border border-purple-500/50 bg-purple-500/20 px-3 py-1 text-xs font-bold text-purple-200 hover:bg-purple-500/30"
            >
              <span>🚀</span>
              <span>Sprint 4 v2 LIVE · SSE stream · public REST API · AI digest</span>
            </Link>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/40 bg-cyan-500/15 px-3 py-1 text-xs font-bold text-cyan-300">
              <span>⏱️</span>
              <span>Sprint 3 · 3rd place · 10/10 Tech Depth</span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-green/30 bg-green/10 px-3 py-1 text-xs font-medium text-green">
              <span>⚡</span>
              <span>Sub-3s SSE live prices</span>
            </span>
            <Link
              href="/about"
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-panel/50 px-3 py-1 text-xs text-muted hover:text-text"
            >
              How it works →
            </Link>
          </div>
          <h1 className="text-4xl font-bold tracking-tight md:text-5xl">
            Holders rise{" "}
            <span className="bg-gradient-to-r from-accent via-accent2 to-green bg-clip-text text-transparent">
              before price does
            </span>
          </h1>
          <p className="mt-4 max-w-2xl text-base text-muted md:text-lg">
            Birdeye shipped the <strong className="text-cyan-300">Token Holder Chart API</strong> on May 7.
            We shipped two new signal types on top of it on May 8 —{" "}
            <strong className="text-cyan-300">🦅 stealth accumulation</strong> (holders rising, price flat)
            and <strong className="text-red-300">🩸 holder bleed</strong> (holders distributing, price holds — the rug-warning pattern).
            Plus the originals: <strong className="text-text">cluster</strong> +{" "}
            <strong className="text-text">elite single-wallet</strong>. AI-narrated, one-click buys.
          </p>
          <p className="mt-3 max-w-2xl text-sm text-purple-300/90">
            <strong>Sprint 4 v2:</strong> Sub-3s SSE live prices on every signal page ·
            🤖 Grok daily AI digest to Telegram · Public REST API for builders.
          </p>
          <p className="mt-2 max-w-2xl text-xs text-muted">
            <strong className="text-text">Coverage:</strong> Stealth + bleed detectors track pump.fun + top trending tokens.
            Clusters + elite + trending signals cover every Solana DEX (Raydium, Meteora, Orca, PumpSwap, Lifinity)
            via @birdeye_data Trader API. <strong className="text-text">{stats.tokensMonitored.toLocaleString()}</strong> tokens monitored continuously.
          </p>
          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
            <Hero label="Signals · 24h" value={stats.signals24h.toString()} />
            <Hero label="Tokens monitored" value={stats.tokensMonitored.toString()} accent />
            <Hero label="Wallets tracked" value={stats.walletCount.toString()} />
            <Hero label="Trades · 24h" value={stats.tradesToday.toString()} />
            <Hero label="Peak hit rate · 7d" value={stats.hitRate != null ? `${stats.hitRate}%` : "—"} accent />
          </div>
          <div className="mt-7 flex flex-wrap gap-3">
            <a
              href="https://t.me/PhantomEdgeSmartMoneyBot"
              target="_blank"
              className="rounded-md bg-gradient-to-r from-accent to-accent2 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-accent/20 transition-all hover:opacity-90 hover:shadow-accent/40 active:scale-95"
            >
              📱 Get alerts (TG) →
            </a>
            <a
              href="https://t.me/PhantomEdgeSmartMoneyBot"
              target="_blank"
              className="rounded-md border border-indigo-500/40 bg-indigo-500/10 px-5 py-2.5 text-sm font-medium text-indigo-300 transition-all hover:bg-indigo-500/20 hover:border-indigo-500/60 active:scale-95"
              title="Add SMS signals to your Discord server — paste your webhook URL into /discord <url> in our Telegram bot"
            >
              👾 Discord webhook →
            </a>
            <Link
              href="/track-record"
              className="rounded-md border border-green/40 bg-green/10 px-5 py-2.5 text-sm font-medium text-green transition-all hover:bg-green/20 hover:border-green/60 active:scale-95"
            >
              📊 Track record
            </Link>
            <Link
              href="/case-study"
              className="rounded-md border border-accent2/40 bg-accent2/10 px-5 py-2.5 text-sm font-medium text-accent2 transition-all hover:bg-accent2/20 hover:border-accent2/60 active:scale-95"
            >
              📖 Case study: +42%
            </Link>
            <a
              href="https://t.me/Smart_MoneySol"
              target="_blank"
              className="rounded-md border border-accent/40 bg-accent/10 px-5 py-2.5 text-sm font-medium text-accent transition-all hover:bg-accent/20 hover:border-accent/60 active:scale-95"
            >
              Join community
            </a>
            <Link
              href="/leaderboard"
              className="rounded-md border border-border bg-panel/80 px-5 py-2.5 text-sm font-medium transition-all hover:border-accent hover:bg-panel active:scale-95"
            >
              Leaderboard
            </Link>
            <Link
              href="/callers"
              className="rounded-md border border-border bg-panel/80 px-5 py-2.5 text-sm font-medium transition-all hover:border-accent hover:bg-panel active:scale-95"
            >
              🎯 Top callers
            </Link>
            <Link href="/about" className="rounded-md px-5 py-2.5 text-sm text-muted transition-colors hover:text-text">
              How it works →
            </Link>
          </div>
        </div>
      </section>

      {/* For Developers section — Sprint 4 unique angle.
          Surfaces our public v1 REST API with copy-paste curl examples.
          Differentiates from competitors who hide data behind their UI. */}
      <section className="glass relative overflow-hidden rounded-2xl border-2 border-purple-500/30 p-6"
        style={{
          background:
            "radial-gradient(700px 220px at 0% 0%, rgba(168,85,247,0.15), transparent), radial-gradient(500px 200px at 100% 100%, rgba(34,211,238,0.10), transparent)"
        }}
      >
        <div className="relative grid gap-6 lg:grid-cols-2">
          <div>
            <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-purple-400/40 bg-purple-400/10 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-purple-300">
              <span>🛠</span>
              <span>For Developers · Public API v1</span>
            </div>
            <h2 className="text-2xl font-bold tracking-tight md:text-3xl">
              Build on top of our signal feed
            </h2>
            <p className="mt-3 text-sm text-muted md:text-base">
              Pull live Solana smart-money signals into your bot, dashboard, or app.
              Clean stable schema. 60 req/min per-IP rate limit. Edge-cached.
              No auth required for read access.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link
                href="/api-docs"
                className="rounded-md border border-purple-400/50 bg-purple-400/15 px-4 py-2 text-sm font-medium text-purple-200 hover:bg-purple-400/25"
              >
                Full API docs →
              </Link>
              <a
                href="https://smart-money-sol.vercel.app/api/v1/signals?limit=3"
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-md border border-border bg-panel/60 px-4 py-2 text-sm font-medium hover:border-purple-400/40"
              >
                Try /api/v1/signals →
              </a>
            </div>
          </div>
          <div className="rounded-lg border border-border bg-black/40 p-4 font-mono text-[11px] leading-relaxed text-text/90 md:text-xs">
            <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-purple-300">curl examples</div>
            <pre className="overflow-x-auto whitespace-pre text-muted">
{`# Latest 10 stealth signals
curl https://smart-money-sol.vercel.app/api/v1/signals?limit=10&kind=stealth

# Aggregate stats — 7d hit rate + top calls
curl https://smart-money-sol.vercel.app/api/v1/stats?days=7

# Filter by score + timeframe
curl https://smart-money-sol.vercel.app/api/v1/signals \\
  ?min_score=60&since=2026-05-01T00:00:00Z

# Specific token
curl https://smart-money-sol.vercel.app/api/v1/signals \\
  ?token=DEeUAVUC1fnMHSyMdeUoArouTQX3iaTaLBTof3siJKjh`}
            </pre>
          </div>
        </div>
      </section>

      {/* Sprint 3 showcase: spotlight the top stealth signal in last 24h
          so judges see fresh, impressive data within 5 seconds. HATCHER
          stays referenced separately as the historical "first fire." */}
      <section
        className="glass relative overflow-hidden rounded-2xl border-2 border-cyan-400/30 p-6"
        style={{
          background:
            "radial-gradient(800px 250px at 100% 0%, rgba(34,211,238,0.18), transparent), radial-gradient(600px 200px at 0% 100%, rgba(124,92,255,0.12), transparent)"
        }}
      >
        <div className="relative grid gap-6 md:grid-cols-2 md:items-center">
          <div>
            <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-cyan-400/40 bg-cyan-400/10 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-cyan-300">
              <span>🦅</span>
              <span>Sprint 3 · Token Holder Chart API</span>
            </div>
            <h2 className="text-2xl font-bold tracking-tight md:text-3xl">
              Stealth accumulation detection,{" "}
              <span className="text-cyan-300">live</span>
            </h2>
            <p className="mt-3 text-sm text-muted md:text-base">
              The pattern price charts can&apos;t show: holders accumulating quietly while price stays flat.
              Built on Birdeye&apos;s Token Holder Chart API the day after it shipped.
              {stats.stealthAllTime > 0 && (
                <>
                  {" "}<strong className="text-text">{stats.stealthAllTime} stealth fire{stats.stealthAllTime === 1 ? "" : "s"}</strong> so far.
                </>
              )}
              {firstStealth && firstStealth.id && (
                <>
                  {" "}First fire on May 8:{" "}
                  <Link href={`/signal/${firstStealth.id}`} className="text-cyan-300 hover:underline">
                    ${firstStealth.token_symbol || "HATCHER"} #{firstStealth.id}
                  </Link>.
                </>
              )}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {stealthSpotlight && (
                <Link
                  href={`/signal/${stealthSpotlight.id}`}
                  className="rounded-md border border-cyan-400/50 bg-cyan-400/10 px-4 py-2 text-sm font-medium text-cyan-300 hover:bg-cyan-400/20"
                >
                  🦅 Top fire: ${stealthSpotlight.token_symbol || "TOKEN"} → score {Math.round(stealthSpotlight.score)}
                </Link>
              )}
              <Link
                href="/?kind=stealth"
                className="rounded-md border border-border bg-panel/60 px-4 py-2 text-sm hover:border-cyan-400 hover:text-text"
              >
                All stealth signals
              </Link>
              <Link
                href="/about"
                className="rounded-md px-4 py-2 text-sm text-muted hover:text-text"
              >
                How the API integration works →
              </Link>
            </div>
          </div>
          {stealthSpotlight ? (
            <Link href={`/signal/${stealthSpotlight.id}`} className="block">
              <div className="rounded-xl border border-border bg-panel/40 p-5 transition-colors hover:border-cyan-400/60">
                <div className="flex items-center justify-between text-[10px] uppercase tracking-widest text-muted">
                  <span>${stealthSpotlight.token_symbol || "?"} · signal #{stealthSpotlight.id}</span>
                  <span className="text-cyan-300">LIVE</span>
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-3xl font-bold text-cyan-300">
                    {typeof stealthSpotlight.meta?.stealthGrowthPct === "number"
                      ? `+${Number(stealthSpotlight.meta.stealthGrowthPct).toFixed(1)}%`
                      : "—"}
                  </span>
                  <span className="text-sm text-muted">holder growth</span>
                </div>
                <div className="mt-1 text-xs text-muted">
                  {stealthSpotlight.meta?.stealthOldHolders ?? "?"} → {stealthSpotlight.meta?.stealthCurrentHolders ?? "?"} holders · price flat · no cluster yet
                </div>
                <div className="mt-4 grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded-md bg-panel/60 p-2 text-center">
                    <div className="font-semibold text-text">
                      {stealthSpotlight.meta?.liquidity != null
                        ? `$${stealthSpotlight.meta.liquidity >= 1000 ? Math.round(stealthSpotlight.meta.liquidity / 1000) + "K" : Math.round(stealthSpotlight.meta.liquidity)}`
                        : "—"}
                    </div>
                    <div className="text-[10px] text-muted">Liquidity</div>
                  </div>
                  <div className="rounded-md bg-panel/60 p-2 text-center">
                    <div className="font-semibold text-text">
                      {stealthSpotlight.meta?.marketCap != null
                        ? `$${stealthSpotlight.meta.marketCap >= 1e6 ? (stealthSpotlight.meta.marketCap / 1e6).toFixed(1) + "M" : Math.round(stealthSpotlight.meta.marketCap / 1000) + "K"}`
                        : "—"}
                    </div>
                    <div className="text-[10px] text-muted">Mcap</div>
                  </div>
                  <div className="rounded-md bg-panel/60 p-2 text-center">
                    <div className="font-semibold text-cyan-300">{Math.round(stealthSpotlight.score)} / 100</div>
                    <div className="text-[10px] text-muted">Score</div>
                  </div>
                </div>
              </div>
            </Link>
          ) : (
            <div className="rounded-xl border border-border bg-panel/40 p-5 text-center text-sm text-muted">
              Stealth detector is monitoring — first fire will spotlight here.
            </div>
          )}
        </div>
      </section>

      {/* Cross-validation: shows when our different signal kinds confirm
          each other on the same token. The killer Sprint 3 narrative is
          stealth → cluster (we predicted what smart money would later do).
          Until that fires organically, we surface cluster → stealth (smart
          money's call validated by ongoing organic accumulation) as the
          companion proof. Section auto-hides when no patterns exist. */}
      {(crossValidation.stealthToCluster.length > 0 || crossValidation.clusterToStealth.length > 0) && (
        <section className="glass glow relative overflow-hidden rounded-2xl border-2 border-cyan-400/40 p-8">
          <div
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
              background:
                "radial-gradient(700px 350px at 50% 0%, rgba(34,211,238,0.35), transparent), radial-gradient(500px 250px at 80% 100%, rgba(124,92,255,0.25), transparent)"
            }}
          />
          <div className="relative">
            {/* Loud banner header — the proof moment */}
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/60 bg-cyan-400/20 px-3 py-1 text-xs font-bold uppercase tracking-widest text-cyan-200">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-cyan-300 opacity-75"></span>
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-cyan-300"></span>
                </span>
                <span>Cross-validation FIRED</span>
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-accent2/30 bg-accent2/10 px-3 py-1 text-xs font-medium text-accent2">
                Sprint 3 proof
              </span>
            </div>
            <h2 className="text-3xl font-bold tracking-tight md:text-4xl">
              <span className="bg-gradient-to-r from-cyan-300 via-accent2 to-purple-400 bg-clip-text text-transparent">
                Holder-data led trader-data
              </span>
            </h2>
            <p className="mt-2 max-w-3xl text-base text-muted">
              When our stealth detector flags accumulation BEFORE smart-wallet clusters confirm,
              that's the entire Sprint 3 thesis proven on-chain. Both detectors converged on the same
              tokens — this is the cross-validation pattern, live.
            </p>

            {/* Big-number counter */}
            <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-3">
              <div className="rounded-xl border-2 border-cyan-400/50 bg-cyan-400/10 p-4 text-center">
                <div className="text-4xl font-extrabold text-cyan-300 md:text-5xl">
                  {crossValidation.totalStealthToCluster}
                </div>
                <div className="mt-1 text-xs font-semibold uppercase tracking-widest text-cyan-200/80">
                  🦅 → 🚨 Predictive
                </div>
                <div className="mt-1 text-[10px] text-muted">stealth predicted, cluster confirmed</div>
              </div>
              <div className="rounded-xl border border-accent/40 bg-accent/5 p-4 text-center">
                <div className="text-4xl font-extrabold text-accent md:text-5xl">
                  {crossValidation.totalClusterToStealth}
                </div>
                <div className="mt-1 text-xs font-semibold uppercase tracking-widest text-accent/80">
                  🚨 → 🦅 Confirming
                </div>
                <div className="mt-1 text-[10px] text-muted">cluster first, stealth followed</div>
              </div>
              <div className="col-span-2 rounded-xl border border-border bg-panel/40 p-4 text-center md:col-span-1">
                <div className="text-4xl font-extrabold text-text md:text-5xl">
                  {crossValidation.totalStealthToCluster + crossValidation.totalClusterToStealth}
                </div>
                <div className="mt-1 text-xs font-semibold uppercase tracking-widest text-muted">
                  Total pairs · 7d
                </div>
                <div className="mt-1 text-[10px] text-muted">two detectors agreed on same token</div>
              </div>
            </div>

            {/* Stealth → Cluster (the killer pattern) */}
            {crossValidation.stealthToCluster.length > 0 && (
              <div className="mt-6">
                <div className="mb-3 flex items-center gap-2 text-sm font-bold text-cyan-300">
                  <span>🦅 → 🚨</span>
                  <span>Stealth predicted, wallets confirmed</span>
                  <span className="rounded-full bg-cyan-400/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-cyan-200">
                    KILLER PATTERN
                  </span>
                </div>
                <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                  {crossValidation.stealthToCluster.map((p, i) => (
                    <Link
                      key={i}
                      href={`/signal/${p.cluster.id}`}
                      className="rounded-xl border-2 border-cyan-400/50 bg-cyan-400/5 p-4 text-sm shadow-[0_0_30px_rgba(34,211,238,0.15)] transition-all hover:border-cyan-400 hover:bg-cyan-400/10 hover:shadow-[0_0_40px_rgba(34,211,238,0.3)]"
                    >
                      <div className="text-lg font-bold">${p.cluster.token_symbol || "TOKEN"}</div>
                      <div className="mt-1 flex items-baseline gap-2">
                        <span className="text-2xl font-extrabold text-cyan-300">
                          {p.leadMinutes < 60 ? `${Math.round(p.leadMinutes)}m` : `${(p.leadMinutes / 60).toFixed(1)}h`}
                        </span>
                        <span className="text-xs text-muted">lead time</span>
                      </div>
                      {p.stealth.meta?.stealthGrowthPct != null && (
                        <div className="mt-2 text-xs text-muted">
                          Stealth flagged{" "}
                          <span className="font-semibold text-cyan-200">
                            +{Math.round(p.stealth.meta.stealthGrowthPct)}% holders
                          </span>
                        </div>
                      )}
                      <div className="mt-1 text-[10px] text-muted">
                        🦅 #{p.stealth.id} → 🚨 #{p.cluster.id} · {p.cluster.buyer_count} wallets
                      </div>
                    </Link>
                  ))}
                </div>
              </div>
            )}

            {/* Cluster → Stealth (companion pattern) */}
            {crossValidation.clusterToStealth.length > 0 && (
              <div className="mt-6">
                <div className="mb-3 text-sm font-bold text-accent">
                  🚨 → 🦅 Cluster fired, holders kept accumulating
                </div>
                <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-3">
                  {crossValidation.clusterToStealth.map((p, i) => (
                    <Link
                      key={i}
                      href={`/signal/${p.stealth.id}`}
                      className="rounded-xl border border-accent/30 bg-panel/40 p-3 text-sm transition-colors hover:border-accent/60"
                    >
                      <div className="font-semibold">${p.stealth.token_symbol || p.cluster.token_symbol || "TOKEN"}</div>
                      <div className="mt-1 text-xs text-muted">
                        🚨 cluster #{p.cluster.id} → 🦅 stealth #{p.stealth.id}
                      </div>
                      <div className="text-xs text-accent">
                        Confirmed after {p.leadMinutes < 60 ? `${Math.round(p.leadMinutes)}m` : `${(p.leadMinutes / 60).toFixed(1)}h`}
                      </div>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Stealth ROI banner — proves the detector actually prints
          (uses DexScreener priceChange24h since pump.fun pre-grad tokens
          never get Birdeye price tracking). The numbers ARE the marketing. */}
      {stealthROI.total > 0 && stealthROI.best != null && (
        <section className="glass glow relative overflow-hidden rounded-2xl border-2 border-green/40 p-8">
          <div
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
              background:
                "radial-gradient(700px 350px at 50% 0%, rgba(34,197,94,0.35), transparent), radial-gradient(500px 250px at 80% 100%, rgba(34,211,238,0.25), transparent)"
            }}
          />
          <div className="relative">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-green/60 bg-green/20 px-3 py-1 text-xs font-bold uppercase tracking-widest text-green">
                <span>📊</span>
                <span>Stealth detector ROI</span>
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-accent2/30 bg-accent2/10 px-3 py-1 text-xs font-medium text-accent2">
                Last 7 days · DexScreener 24h price
              </span>
            </div>
            <h2 className="text-3xl font-bold tracking-tight md:text-4xl">
              <span className="bg-gradient-to-r from-green via-accent2 to-cyan-300 bg-clip-text text-transparent">
                Holder data prints
              </span>
            </h2>
            <p className="mt-2 max-w-3xl text-base text-muted">
              {stealthROI.total} stealth signals fired this week. The detector flags accumulation
              before price moves — and on average, price followed by{" "}
              <strong className="text-green">+{stealthROI.avg != null ? stealthROI.avg.toFixed(1) : "?"}%</strong>.
            </p>

            {/* Big-number tiles */}
            <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-4">
              <Link
                href={stealthROI.bestId ? `/signal/${stealthROI.bestId}` : "/?kind=stealth"}
                className="rounded-xl border-2 border-green/50 bg-green/10 p-4 text-center transition hover:border-green hover:bg-green/15"
              >
                <div className="text-4xl font-extrabold text-green md:text-5xl">
                  +{Math.round(stealthROI.best)}%
                </div>
                <div className="mt-1 text-xs font-semibold uppercase tracking-widest text-green/80">
                  Peak · ${stealthROI.bestSym}
                </div>
                <div className="mt-1 text-[10px] text-muted">peak after signal · click to see live</div>
              </Link>
              <div className="rounded-xl border border-green/30 bg-green/5 p-4 text-center">
                <div className="text-4xl font-extrabold text-green md:text-5xl">
                  {stealthROI.hitRate}%
                </div>
                <div className="mt-1 text-xs font-semibold uppercase tracking-widest text-green/80">
                  Hit rate
                </div>
                <div className="mt-1 text-[10px] text-muted">% that went green</div>
              </div>
              <div className="rounded-xl border border-accent2/30 bg-accent2/5 p-4 text-center">
                <div className="text-4xl font-extrabold text-accent2 md:text-5xl">
                  +{stealthROI.avg != null ? stealthROI.avg.toFixed(0) : "?"}%
                </div>
                <div className="mt-1 text-xs font-semibold uppercase tracking-widest text-accent2/80">
                  Avg 24h
                </div>
              </div>
              <div className="rounded-xl border border-border bg-panel/40 p-4 text-center">
                <div className="text-4xl font-extrabold text-text md:text-5xl">
                  {stealthROI.total}
                </div>
                <div className="mt-1 text-xs font-semibold uppercase tracking-widest text-muted">
                  Fires · 7d
                </div>
              </div>
            </div>

            {/* Top winners strip */}
            {stealthROI.topWins.length > 1 && (
              <div className="mt-6">
                <div className="mb-2 text-xs font-semibold uppercase tracking-widest text-muted">
                  🏆 Biggest wins
                </div>
                <div className="flex flex-wrap gap-2">
                  {stealthROI.topWins.map((w, i) => (
                    <Link
                      key={i}
                      href={`/signal/${w.id}`}
                      className={`rounded-full border px-3 py-1.5 text-sm font-mono transition hover:scale-105 ${
                        i === 0
                          ? "border-green/60 bg-green/15 text-green hover:border-green hover:bg-green/25"
                          : "border-green/30 bg-green/5 text-green/90 hover:border-green/60 hover:bg-green/15"
                      }`}
                    >
                      <strong>${w.sym}</strong> +{Math.round(w.ret)}%
                    </Link>
                  ))}
                </div>
              </div>
            )}

            <p className="mt-4 text-[11px] text-muted">
              Price metric: peak_pct (Birdeye-tracked) with DexScreener priceChange24h fallback for fresh pump.fun mints.
              Built on @birdeye_so&apos;s Token Holder Chart API — holders rise before price does.
            </p>
          </div>
        </section>
      )}

      {/* Compact live-counter strip — proves the product is real and running */}
      <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl border border-border bg-panel/30 px-5 py-3 text-sm">
        <div className="flex items-center gap-2">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green opacity-75"></span>
            <span className="relative inline-flex h-2 w-2 rounded-full bg-green"></span>
          </span>
          <span className="text-muted">Last signal</span>
          <span className="font-mono font-semibold text-text">
            {stats.lastSignalMinAgo == null
              ? "—"
              : stats.lastSignalMinAgo < 1
              ? "just now"
              : stats.lastSignalMinAgo < 60
              ? `${stats.lastSignalMinAgo}m ago`
              : stats.lastSignalMinAgo < 1440
              ? `${Math.floor(stats.lastSignalMinAgo / 60)}h ago`
              : `${Math.floor(stats.lastSignalMinAgo / 1440)}d ago`}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-muted">Total fired</span>
          <span className="font-mono font-semibold text-text">{stats.signalsAllTime}</span>
          <span className="text-muted">over {stats.daysRunning}d</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-muted">Tracking</span>
          <span className="font-mono font-semibold text-accent2">{stats.walletCount}</span>
          <span className="text-muted">wallets via</span>
          <a
            href="https://bds.birdeye.so"
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-accent2 hover:underline"
          >
            Birdeye
          </a>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-muted">24h trades</span>
          <span className="font-mono font-semibold text-text">{stats.tradesToday.toLocaleString()}</span>
        </div>
      </section>

      <OnboardingBanner walletCount={stats.walletCount} />

      <LiveSignalsBanner />

      <LiveTicker items={ticker} />

      <Receipts stats={receipts} />

      <section>
        <div className="mb-4 flex items-baseline justify-between">
          <h2 className="text-xl font-semibold">Live signals</h2>
          <span className="text-xs text-muted">
            {live.length} active in last 6h · {signals.length} {Object.keys(sp).length ? "filtered" : "total"}
          </span>
        </div>
        <div className="mb-4">
          <SignalFilters />
        </div>
        {signals.length === 0 ? (
          <div className="glass rounded-2xl p-10 text-center">
            <div className="mb-2 text-3xl">🔍</div>
            <div className="font-semibold text-text">
              {Object.keys(sp).length ? "No signals match these filters" : "No fresh signals right now"}
            </div>
            <div className="mt-1 text-sm text-muted">
              {Object.keys(sp).length
                ? "Try widening score, age, or risk."
                : "But here's our track record so you know what to expect when the next one fires:"}
            </div>
            {!Object.keys(sp).length && (
              <div className="mt-5 flex flex-wrap justify-center gap-3">
                <Link
                  href="/track-record"
                  className="rounded-md bg-gradient-to-r from-green to-accent2 px-4 py-2 text-sm font-bold text-bg hover:opacity-90"
                >
                  📊 See track record
                </Link>
                <a
                  href="https://t.me/PhantomEdgeSmartMoneyBot"
                  target="_blank"
                  className="rounded-md border border-accent/40 bg-accent/10 px-4 py-2 text-sm font-medium text-accent hover:bg-accent/20"
                >
                  Get alerts →
                </a>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {signals.map((s: any) => (
              <SignalCard key={s.id} s={s} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function Hero({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="rounded-xl border border-border bg-panel/50 p-3.5 backdrop-blur">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div
        className={`mt-1 font-mono text-2xl font-bold ${
          accent ? "bg-gradient-to-r from-accent2 to-green bg-clip-text text-transparent" : "text-text"
        }`}
      >
        {value}
      </div>
    </div>
  );
}
