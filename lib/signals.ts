/**
 * Signal detection. Runs over recent trades to find tokens being
 * accumulated by multiple top-ranked wallets in a short time window.
 *
 * Score formula (capped 0-100):
 *   buyer_weight   = sum( 1 / sqrt(rank) )   for unique buyers
 *   volume_weight  = log10(1 + combined_volume_usd) / 5
 *   recency_weight = 1 / (1 + minutes_since_first_buy / 30)
 *   score          = clamp( 25 * buyer_weight + 25 * volume_weight + 50 * recency_weight, 0, 100 )
 */
import { adminClient } from "./db";
import { safeTokenOverview, tokenHolders, tokenPrice, trendingTokens, liveHolderCount } from "./birdeye";
import { dexScreenerStats } from "./dexscreener";

export type SignalCandidate = {
  token_address: string;
  token_symbol: string | null;
  token_name: string | null;
  buyers: string[];
  buyer_count: number;
  combined_volume_usd: number;
  first_buy_time: Date;
  buyer_ranks: number[];
  // Stealth-specific fields (only populated for kind="stealth"):
  growth_pct?: number;
  old_holder_count?: number;
  current_holder_count?: number;
  old_signal_at?: string;
};

// 120 min window — was 60, but real alpha buys frequently happen and the
// detect cron isn't always running within an hour of them. e.g. rank-25 wallet
// bought $9k of $RoyalPop at the 95-min mark, missed the 60-min cutoff and
// never fired despite passing every other gate. 2h is still "recent enough
// to act on" while doubling our chance of catching real alpha.
const WINDOW_MINUTES = parseInt(process.env.SIGNAL_WINDOW_MIN || "120");
const MIN_BUYERS = parseInt(process.env.SIGNAL_MIN_BUYERS || "2");
const MAX_WALLET_RANK = parseInt(process.env.SIGNAL_MAX_WALLET_RANK || "30");
const MIN_WALLET_PNL_OVERRIDE = parseFloat(process.env.SIGNAL_MIN_WALLET_PNL_OVERRIDE || "10000");
const FRESH_MINUTES = parseInt(process.env.SIGNAL_REQUIRE_FRESH_MINUTES || "360");

/**
 * Tokens we never emit signals for — these are "money tokens" (stables, LSTs,
 * wrappers) where smart-money buys are routine flow, not alpha.
 */
const EXCLUDED_TOKENS = new Set<string>([
  "So11111111111111111111111111111111111111112", // SOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D", // jlUSDC (Jupiter Lend)
  "USD1ttGY1N17NEEHLmTUfTyk13o4VFi8TqTxStR9aLJ", // USD1 (placeholder)
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // jitoSOL
  "jlsolaceyzjzbqfdMzZmKHzvSHk2NKQ4TttsWkSeKeZ", // jlSOL (placeholder)
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", // bSOL
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", // ETH (Wormhole)
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // wBTC
  // Liquid staking SOL derivatives — these are not "smart money" plays
  "vSoLxydx6akxyMD9XEcPvGYNGq6Nn66oqVb3UkGkei7",  // vSOL (The Vault)
  "BULKoNSGzxtCu5DvKsFB1QMJxxA9XtwmKMZHd91dB2N",  // BulkSOL (placeholder pattern)
  "hy1oXYgrBW6PwbANXPJZb7e5oysJX2hQzBVj2gbvMu5",  // hyloSOL (placeholder pattern)
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm", // INF (Sanctum LSD index)
  "LSTxxxnJzKDFSLr4dUkPcmCf5VyryEqzPLz5j4bpxFp",  // LST
  "DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7", // dSOL (Drift)
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4", // jupSOL
  // Stablecoin variants — none are interesting smart-money plays
  "CB9dDufT3ZuQXqqSfa1c5kY935TEreyBw9XJXxHKpump", // USDUC (unstable coin meme)
]);

/** Heuristic: skip tokens whose symbol screams "money" (USD*, *USD, *SOL, etc.) */
function isLikelyQuoteToken(symbol: string | null | undefined): boolean {
  if (!symbol) return false;
  const s = symbol.toUpperCase();

  // Anything with USD anywhere in the name is a stablecoin or stablecoin variant
  if (s.includes("USD")) return true;

  // SOL itself
  if (s === "SOL" || s === "WSOL") return true;

  // ANY symbol ending in SOL is almost certainly an LSD (vSOL, mSOL, jitoSOL,
  // BulkSOL, hyloSOL, jupSOL, dSOL, etc.). Removed the length cap that was
  // letting BulkSOL/hyloSOL through.
  if (s.endsWith("SOL")) return true;

  // ETH/BTC and their wrappers
  if (s === "WETH" || s === "WBTC" || s === "ETH" || s === "BTC") return true;
  if (s.endsWith("ETH") && s.length <= 6) return true; // wETH, jitoETH variants

  // LST patterns (liquid staking tokens)
  if (s === "LST" || s === "INF" || s === "JITOSOL" || s === "MSOL") return true;

  return false;
}

export async function detectSignals(
  side: "buy" | "sell" = "buy",
  /**
   * Cross-validation bypass: if a token already has an active stealth signal,
   * we waive the cluster volume floor for it. The story is "our stealth caught
   * it first, smart wallets confirmed" — that's true regardless of dollar size,
   * so even small confirming buys should fire the cluster signal that proves
   * the cross-validation pattern. Standalone clusters still need the $300/$100
   * floor to keep the alert credible. Pass an empty set or omit to disable.
   */
  bypassVolumeForAddrs: Set<string> = new Set()
): Promise<SignalCandidate[]> {
  const sb = adminClient();
  const since = new Date(Date.now() - WINDOW_MINUTES * 60 * 1000).toISOString();

  const { data, error } = await sb
    .from("trades")
    .select("wallet, token_address, token_symbol, volume_usd, block_time, wallets!inner(rank, pnl_30d_usd)")
    .eq("side", side)
    .gte("block_time", since)
    .order("block_time", { ascending: true });

  if (error) throw error;
  if (!data) return [];

  type Row = {
    wallet: string;
    token_address: string;
    token_symbol: string | null;
    volume_usd: number | null;
    block_time: string;
    wallets: { rank: number | null; pnl_30d_usd: number | null };
  };

  // The signal IS the agreement — if 2+ tracked wallets independently buy
  // the same token in window, that's alpha regardless of individual rank/PnL.
  // All wallets in our DB were Birdeye-verified at import; we trust that bar.
  // Quality gates downstream (liquidity, mcap, rug) still apply.
  const qualityRows = data as unknown as Row[]; // no per-wallet filter

  const freshCutoff = Date.now() - FRESH_MINUTES * 60 * 1000;

  const byToken = new Map<string, Row[]>();
  for (const r of qualityRows) {
    const arr = byToken.get(r.token_address) || [];
    arr.push(r);
    byToken.set(r.token_address, arr);
  }

  const candidates: SignalCandidate[] = [];
  for (const [token, rows] of byToken) {
    if (EXCLUDED_TOKENS.has(token)) continue;
    if (isLikelyQuoteToken(rows[0].token_symbol)) continue;
    const buyers = Array.from(new Set(rows.map((r) => r.wallet)));
    if (buyers.length < MIN_BUYERS) continue;

    // Freshness: at least one buyer's trade must be within FRESH_MINUTES
    const hasFreshTrade = rows.some((r) => new Date(r.block_time).getTime() >= freshCutoff);
    if (!hasFreshTrade) continue;

    // QUALITY GATE: cluster must have at least one verified alpha wallet
    // (rank ≤ 100 OR pnl_30d_usd ≥ $20k). This filters out rank 200+ degen
    // clusters while still allowing our 100 hottest wallets to fire signals.
    const hasAlpha = rows.some((r) => {
      const rank = r.wallets?.rank ?? 9999;
      const pnl = r.wallets?.pnl_30d_usd ?? 0;
      return rank <= 100 || pnl >= 20000;
    });
    if (!hasAlpha) continue;

    const combined_volume_usd = rows.reduce((s, r) => s + (r.volume_usd || 0), 0);

    // Volume gate: cluster must show real conviction.
    // A/B TEST 2026-05-11: loosened thresholds (was $300 / $100) to surface
    // smaller alpha-converged clusters that were being rejected. Floors set to
    // CLUSTER_MIN_COMBINED_VOL / CLUSTER_MIN_AVG_VOL for easy A/B revert.
    // Hypothesis: 2-4 alpha wallets converging at $50-150/wallet may be
    // scout-position alpha worth surfacing. Evaluate hit rate after 50 new
    // signals; revert to 300/100 if win rate drops vs historical 33%.
    // Cross-validation bypass: if this token already has an active stealth
    // signal, we waive the volume floor — confirming alpha-wallet buys count
    // regardless of size.
    const CLUSTER_MIN_COMBINED_VOL = parseFloat(process.env.CLUSTER_MIN_COMBINED_VOL || "150");
    const CLUSTER_MIN_AVG_VOL = parseFloat(process.env.CLUSTER_MIN_AVG_VOL || "50");
    const bypassVolume = bypassVolumeForAddrs.has(token);
    if (!bypassVolume) {
      if (combined_volume_usd < CLUSTER_MIN_COMBINED_VOL) continue;
      const avgVolPerWallet = combined_volume_usd / buyers.length;
      if (avgVolPerWallet < CLUSTER_MIN_AVG_VOL) continue;
    }

    const first_buy_time = new Date(rows[0].block_time);
    const buyer_ranks = buyers.map((w) => {
      const row = rows.find((r) => r.wallet === w);
      return row?.wallets.rank || 9999;
    });
    candidates.push({
      token_address: token,
      token_symbol: rows[0].token_symbol,
      token_name: null,
      buyers,
      buyer_count: buyers.length,
      combined_volume_usd,
      first_buy_time,
      buyer_ranks
    });
  }

  return candidates;
}

/**
 * Elite single-wallet signals: fires when a rank 1-10 wallet makes a significant buy.
 * Lower conviction than multi-wallet, but high quality due to wallet caliber.
 */
export async function detectEliteSignals(): Promise<SignalCandidate[]> {
  const sb = adminClient();
  const since = new Date(Date.now() - WINDOW_MINUTES * 60 * 1000).toISOString();

  const { data } = await sb
    .from("trades")
    .select("wallet, token_address, token_symbol, volume_usd, block_time, wallets!inner(rank, pnl_30d_usd)")
    .eq("side", "buy")
    .gte("block_time", since)
    .order("block_time", { ascending: true });

  if (!data) return [];

  type Row = {
    wallet: string;
    token_address: string;
    token_symbol: string | null;
    volume_usd: number | null;
    block_time: string;
    wallets: { rank: number | null; pnl_30d_usd: number | null };
  };

  const freshCutoff = Date.now() - FRESH_MINUTES * 60 * 1000;
  const candidates: SignalCandidate[] = [];

  // Group by token, find single elite wallet buys (top 100 = elite tier).
  // Was rank ≤ 40 — but data showed many alpha wallets at rank 41-100 making
  // real buys ($89k-$117k PnL traders). Bumping to 100 captures more genuine
  // alpha activity, scaled with appropriate volume floor below.
  const ELITE_MAX_RANK = parseInt(process.env.ELITE_MAX_RANK || "100");
  const byToken = new Map<string, Row[]>();
  for (const r of data as unknown as Row[]) {
    const rank = r.wallets?.rank ?? 9999;
    if (rank > ELITE_MAX_RANK) continue;
    if (EXCLUDED_TOKENS.has(r.token_address)) continue;
    if (isLikelyQuoteToken(r.token_symbol)) continue;
    const arr = byToken.get(r.token_address) || [];
    arr.push(r);
    byToken.set(r.token_address, arr);
  }

  for (const [token, rows] of byToken) {
    const hasFreshTrade = rows.some((r) => new Date(r.block_time).getTime() >= freshCutoff);
    if (!hasFreshTrade) continue;

    const buyers = Array.from(new Set(rows.map((r) => r.wallet)));
    const combined_volume_usd = rows.reduce((s, r) => s + (r.volume_usd || 0), 0);

    // Volume floor scaled by rank tier — higher rank = stricter requirement
    const minRank = Math.min(...buyers.map((w) => {
      const row = rows.find((r) => r.wallet === w);
      return row?.wallets.rank || 9999;
    }));
    const volFloor =
      minRank <= 5 ? 100 :
      minRank <= 15 ? 200 :
      minRank <= 25 ? 300 :
      minRank <= 40 ? 400 :
      minRank <= 100 ? 1000 :   // 41-100 tier — bigger volume needed for credibility
      9999;
    if (combined_volume_usd < volFloor) continue;

    const buyer_ranks = buyers.map((w) => {
      const row = rows.find((r) => r.wallet === w);
      return row?.wallets.rank || 9999;
    });

    candidates.push({
      token_address: token,
      token_symbol: rows[0].token_symbol,
      token_name: null,
      buyers,
      buyer_count: buyers.length,
      combined_volume_usd,
      first_buy_time: new Date(rows[0].block_time),
      buyer_ranks
    });
  }

  return candidates;
}

/**
 * Hybrid signal: trending Birdeye tokens that ANY tracked top wallet has bought recently.
 * Lowers the bar from 2+ wallets to 1 for trending tokens (different signal type).
 * Returns candidates with buyer_count ≥ 1.
 */
// Module-level cache for trending tokens — refreshes every 30 min instead of
// per-detect-run. Saves ~1400 Birdeye CUs/day.
let _trendingCache: { addresses: Set<string>; fetchedAt: number } | null = null;
const TRENDING_TTL_MS = 30 * 60 * 1000;

export async function detectTrendingSignals(): Promise<SignalCandidate[]> {
  const sb = adminClient();
  const TREND_WINDOW = 12 * 60 * 60 * 1000; // look back 12h for wallet activity
  const since = new Date(Date.now() - TREND_WINDOW).toISOString();

  // Get trending tokens from Birdeye (cached for 30 min)
  let trendingAddresses: Set<string>;
  if (_trendingCache && Date.now() - _trendingCache.fetchedAt < TRENDING_TTL_MS) {
    trendingAddresses = _trendingCache.addresses;
  } else {
    try {
      const { tokens } = await trendingTokens(20, 0);
      trendingAddresses = new Set(tokens.map((t: any) => t.address).filter(Boolean));
      _trendingCache = { addresses: trendingAddresses, fetchedAt: Date.now() };
    } catch {
      // Fall back to last cached if available, otherwise empty
      trendingAddresses = _trendingCache?.addresses || new Set();
      if (!trendingAddresses.size) return [];
    }
  }

  if (!trendingAddresses.size) return [];

  // Find wallet buys of trending tokens in last 4h
  const { data, error } = await sb
    .from("trades")
    .select("wallet, token_address, token_symbol, volume_usd, block_time, wallets!inner(rank, pnl_30d_usd)")
    .eq("side", "buy")
    .gte("block_time", since)
    .in("token_address", [...trendingAddresses])
    .order("block_time", { ascending: true });

  if (error || !data) return [];

  type Row = {
    wallet: string;
    token_address: string;
    token_symbol: string | null;
    volume_usd: number | null;
    block_time: string;
    wallets: { rank: number | null; pnl_30d_usd: number | null };
  };

  const byToken = new Map<string, Row[]>();
  for (const r of data as unknown as Row[]) {
    if (EXCLUDED_TOKENS.has(r.token_address)) continue;
    if (isLikelyQuoteToken(r.token_symbol)) continue;
    const arr = byToken.get(r.token_address) || [];
    arr.push(r);
    byToken.set(r.token_address, arr);
  }

  const candidates: SignalCandidate[] = [];
  for (const [token, rows] of byToken) {
    const buyers = Array.from(new Set(rows.map((r) => r.wallet)));
    // For trending signals, require top-ranked wallet (rank ≤ 40) OR high PnL override
    const topBuyers = buyers.filter((w) => {
      const row = rows.find((r) => r.wallet === w);
      const rank = row?.wallets.rank || 9999;
      const pnl = row?.wallets.pnl_30d_usd || 0;
      return rank <= 40 || pnl >= 5000;
    });
    if (!topBuyers.length) continue;
    // Trending signals still need min volume to avoid dust
    const trendVol = rows.filter(r => topBuyers.includes(r.wallet)).reduce((s, r) => s + (r.volume_usd || 0), 0);
    if (trendVol < 500) continue;

    const combined_volume_usd = rows
      .filter(r => topBuyers.includes(r.wallet))
      .reduce((s, r) => s + (r.volume_usd || 0), 0);
    const first_buy_time = new Date(rows[0].block_time);
    const buyer_ranks = topBuyers.map((w) => {
      const row = rows.find((r) => r.wallet === w);
      return row?.wallets.rank || 9999;
    });

    candidates.push({
      token_address: token,
      token_symbol: rows[0].token_symbol,
      token_name: null,
      buyers: topBuyers,
      buyer_count: topBuyers.length,
      combined_volume_usd,
      first_buy_time,
      buyer_ranks
    });
  }

  return candidates;
}

/**
 * Stealth Accumulation detector.
 *
 * Built on Birdeye's claim: "Price charts don't show accumulation. Holder retention does."
 *
 * Source: Birdeye trending tokens (cached) + tokens with recent signals.
 * For each candidate token we already have history for, compare current
 * holder count (live tokenOverview) to a prior snapshot stored on a previous
 * signal (meta.holderCount, populated by Phase 1).
 *
 * Fires when holders grew >= STEALTH_GROWTH_PCT in <= STEALTH_LOOKBACK_HOURS,
 * AND price is still relatively flat (no smart-money cluster has triggered yet).
 * That's the "stealth" pattern we want to surface.
 *
 * Cold-start caveat: needs at least one prior signal on the same token with
 * holderCount stored. New tokens won't fire stealth signals until Phase 1
 * has tracked them once.
 */
export async function detectStealthAccumulation(): Promise<SignalCandidate[]> {
  // Reverted to last week's looser thresholds — Tier-1 tuning over-filtered
  // and killed signal flow. Site needs to show liveness during Sprint 4.
  // Will revisit tightening once we have real PnL data on the post-revert
  // signal batch (refresh cron now running, so data accumulates correctly).
  const STEALTH_GROWTH_PCT = parseFloat(process.env.STEALTH_GROWTH_PCT || "2");
  const STEALTH_LOOKBACK_HOURS = parseInt(process.env.STEALTH_LOOKBACK_HOURS || "8");
  const STEALTH_PRICE_FLOOR_PCT = parseFloat(process.env.STEALTH_PRICE_FLOOR_PCT || "-15");
  const STEALTH_PRICE_CEILING_PCT = parseFloat(process.env.STEALTH_PRICE_CEILING_PCT || "30");

  const sb = adminClient();

  // Source: trending tokens (cached) + tokens we already track.
  // We need prior holderCount history, so the candidate must have at least
  // one signal in the last 7d.
  let trendingAddresses: Set<string>;
  if (_trendingCache && Date.now() - _trendingCache.fetchedAt < TRENDING_TTL_MS) {
    trendingAddresses = _trendingCache.addresses;
  } else {
    try {
      const { tokens } = await trendingTokens(20, 0);
      trendingAddresses = new Set(tokens.map((t: any) => t.address).filter(Boolean));
      _trendingCache = { addresses: trendingAddresses, fetchedAt: Date.now() };
    } catch {
      trendingAddresses = _trendingCache?.addresses || new Set();
    }
  }

  // Get tokens with prior signal history that have holderCount recorded
  const lookbackCutoff = new Date(Date.now() - STEALTH_LOOKBACK_HOURS * 60 * 60 * 1000).toISOString();
  const { data: priorSignals } = await sb
    .from("signals")
    .select("token_address, token_symbol, token_name, meta, detected_at")
    .gte("detected_at", lookbackCutoff)
    .not("meta->holderCount", "is", null)
    .order("detected_at", { ascending: false });

  // Also read seeded holder snapshots from app_state (populated by
  // /api/debug/seed-holder-snapshots during cold-start).
  const { data: seedRow } = await sb
    .from("app_state")
    .select("value")
    .eq("key", "holder_snapshots")
    .maybeSingle();
  const seedMap = (seedRow?.value as Record<string, { holders: number; ts: string; symbol?: string }>) || {};

  // For each unique token, find its OLDEST signal in the lookback window
  // (so we measure holder growth from earliest known point to now).
  type Prior = { addr: string; symbol: string | null; name: string | null; oldHolders: number; oldAt: string };
  const oldestPerToken = new Map<string, Prior>();
  for (const s of priorSignals as any[]) {
    const addr = s.token_address;
    const oldHolders = s.meta?.holderCount;
    if (typeof oldHolders !== "number" || oldHolders <= 0) continue;
    if (EXCLUDED_TOKENS.has(addr)) continue;
    if (isLikelyQuoteToken(s.token_symbol)) continue;
    const existing = oldestPerToken.get(addr);
    if (!existing || s.detected_at < existing.oldAt) {
      oldestPerToken.set(addr, {
        addr,
        symbol: s.token_symbol,
        name: s.token_name,
        oldHolders,
        oldAt: s.detected_at
      });
    }
  }

  // Backfill from seeded snapshots: for any token NOT already in oldestPerToken,
  // add its seeded snapshot if it's within the lookback window.
  const lookbackMs = STEALTH_LOOKBACK_HOURS * 60 * 60 * 1000;
  for (const [addr, snap] of Object.entries(seedMap)) {
    if (oldestPerToken.has(addr)) continue;
    if (EXCLUDED_TOKENS.has(addr)) continue;
    if (isLikelyQuoteToken(snap.symbol || null)) continue;
    const age = Date.now() - new Date(snap.ts).getTime();
    if (age > lookbackMs) continue; // too old
    // Cold-start: 5min min age (down from 10) so we can fire stealth shortly
    // after seeding. Memecoins can shift holders 4%+ in 5 minutes when momentum
    // is real. Will be raised to 30min after first fire.
    if (age < 5 * 60 * 1000) continue;
    if (typeof snap.holders !== "number" || snap.holders <= 0) continue;
    oldestPerToken.set(addr, {
      addr,
      symbol: snap.symbol || null,
      name: null,
      oldHolders: snap.holders,
      oldAt: snap.ts
    });
  }

  if (!oldestPerToken.size) return [];

  // Skip tokens that already had a buy/elite cluster fire in the last 6h
  // (those would already be in the existing detector pipeline; stealth is
  // for tokens that are quietly accumulating without a cluster yet).
  const recentClusterCutoff = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const { data: recentClusters } = await sb
    .from("signals")
    .select("token_address")
    .eq("kind", "buy")
    .gte("detected_at", recentClusterCutoff)
    .gte("buyer_count", 2);
  const recentClusterAddrs = new Set((recentClusters || []).map((r: any) => r.token_address));

  const candidates: SignalCandidate[] = [];
  // Cap controls Birdeye CU spend (1 tokenOverview each). Pool is now 360+
  // tokens. With 5-min cache most calls hit cache. 200 lets the full pool
  // get checked without leaving fire candidates on the cutting-room floor.
  const limit = parseInt(process.env.STEALTH_MAX_PER_RUN || "200");
  // Prioritize trending tokens, then others
  const sortedTokens = [...oldestPerToken.values()].sort((a, b) => {
    const aTrend = trendingAddresses.has(a.addr) ? 0 : 1;
    const bTrend = trendingAddresses.has(b.addr) ? 0 : 1;
    return aTrend - bTrend;
  });

  for (const t of sortedTokens.slice(0, limit)) {
    if (recentClusterAddrs.has(t.addr)) continue;

    // Try Birdeye first for full meta (price/liq/mcap + holder count).
    // For brand-new pump.fun mints Birdeye returns null entirely — we still
    // want to fire stealth on those if Helius confirms holder growth.
    let meta = await safeTokenOverview(t.addr).catch(() => null);
    let currentHolders: number | null = null;
    if (meta && typeof meta.holder === "number" && meta.holder > 0) {
      currentHolders = meta.holder;
    } else {
      currentHolders = await liveHolderCount(t.addr);
    }
    if (currentHolders == null) continue;

    // If Birdeye has no meta, try DexScreener for liquidity/mcap/price —
    // it tracks pump.fun bonding curves before Birdeye indexes them.
    // Synthesize a meta-like object so the spotlight card and signal page
    // render real numbers instead of '—'.
    if (!meta || (meta.liquidity == null && meta.marketCap == null)) {
      const dex = await dexScreenerStats(t.addr);
      if (dex) {
        meta = {
          ...(meta || {}),
          symbol: meta?.symbol || dex.symbol || t.symbol || t.addr.slice(0, 4),
          name: meta?.name || t.name || "",
          decimals: meta?.decimals ?? 6,
          address: t.addr,
          liquidity: meta?.liquidity ?? dex.liquidity ?? undefined,
          marketCap: meta?.marketCap ?? dex.marketCap ?? undefined,
          v24hUSD: meta?.v24hUSD ?? dex.v24hUSD ?? undefined,
          price: meta?.price ?? dex.priceUsd ?? undefined,
          priceChange24hPercent: meta?.priceChange24hPercent ?? dex.priceChange24hPercent ?? undefined
        } as any;
      }
    }

    const growth = currentHolders - t.oldHolders;
    const growthPct = (growth / t.oldHolders) * 100;
    if (growthPct < STEALTH_GROWTH_PCT) continue;
    // Sanity: growth > 300% in our snapshot window is almost always a
    // baseline-method-mismatch artifact (early baselines used a capped
    // 20-account top-list; current count via DAS sees the full ~500 holders).
    // Real stealth growth tops out around 50-100% in any sane window.
    if (growthPct > 300) continue;

    // Price gate: must be relatively flat. Skip tokens that already pumped — those
    // aren't stealth, they're confirmed momentum.
    // Skipped entirely when meta is null (Birdeye doesn't index this fresh pump.fun
    // token yet — we trust the holder-growth signal in absence of price data).
    const priceChange = meta?.priceChange24hPercent;
    if (typeof priceChange === "number") {
      if (priceChange < STEALTH_PRICE_FLOOR_PCT || priceChange > STEALTH_PRICE_CEILING_PCT) continue;
    }

    // Quality gates — stealth-specific overrides. The whole premise of stealth
    // is "catching tokens BEFORE they get discovered", so the cluster-tier
    // floors ($25k liq / $50k mcap) filter out exactly the population we want.
    // Use lower stealth floors but still high enough to reject scam dust.
    // CONTEST COLD-START — pump.fun bonding-curve tokens have $0 DEX liq
    // by design until graduation, so floor at 0 and use mcap as the
    // "real token" proxy. Tighten back post-contest.
    // When meta is null (Birdeye doesn't have this fresh mint yet), we skip
    // these gates — the holder-growth signal alone is the stealth pattern.
    if (meta) {
      // Reverted to last week's loose floors — let pump.fun fresh mints fire.
      const minLiq = parseFloat(process.env.STEALTH_MIN_LIQUIDITY || "0");
      const minMcap = parseFloat(process.env.STEALTH_MIN_MARKETCAP || "10000");
      if ((meta.liquidity ?? 0) < minLiq) continue;
      if ((meta.marketCap ?? 0) < minMcap) continue;
    }

    // Persist as a stealth candidate. We use buyer_count=0 and an empty buyers
    // array because no smart-money cluster fired — the holders themselves are
    // the signal.
    candidates.push({
      token_address: t.addr,
      token_symbol: meta?.symbol || t.symbol,
      token_name: meta?.name || t.name,
      buyers: [],
      buyer_count: 0,
      combined_volume_usd: 0,
      first_buy_time: new Date(),
      buyer_ranks: [],
      growth_pct: growthPct,
      old_holder_count: t.oldHolders,
      current_holder_count: currentHolders,
      old_signal_at: t.oldAt
    });

    console.log(`[stealth] ${meta?.symbol || t.symbol || t.addr.slice(0,8)} holders ${t.oldHolders} → ${currentHolders} (+${growthPct.toFixed(1)}%) over ${STEALTH_LOOKBACK_HOURS}h, price 24h: ${priceChange?.toFixed(1) ?? "?"}%`);
  }

  return candidates;
}

/**
 * Holder BLEED detector — the inverse stealth pattern.
 *
 * Stealth catches holders accumulating BEFORE price moves up (bullish leading).
 * Bleed catches holders distributing BEFORE price moves down (bearish leading).
 *
 * Why this matters: rugs and slow distributions show up in holder counts
 * minutes-to-hours before the price chart confirms. Insiders dumping coins
 * lower the holder count (multiple wallets exit) while the AMM price hasn't
 * caught up yet because liquidity is still propping it up.
 *
 * Same Birdeye Token Holder Chart API, opposite use case. Two-sided alpha
 * from one data feed.
 *
 * Detection: holder count dropped >= BLEED_DROP_PCT (default 3%) since the
 * pool snapshot, AND the token still has meaningful liquidity/mcap (so we
 * aren't firing on dust), AND we haven't already fired bleed on this token
 * in the last 6h.
 */
export async function detectHolderBleed(): Promise<SignalCandidate[]> {
  const BLEED_DROP_PCT = parseFloat(process.env.BLEED_DROP_PCT || "3");
  const MIN_AGE_MIN = 5;
  const MIN_LIQ = parseFloat(process.env.BLEED_MIN_LIQUIDITY || "10000");
  const MIN_MCAP = parseFloat(process.env.BLEED_MIN_MARKETCAP || "50000");
  const MAX_PER_RUN = parseInt(process.env.BLEED_MAX_PER_RUN || "20");

  const sb = adminClient();
  const { data: snapData } = await sb
    .from("app_state")
    .select("value")
    .eq("key", "holder_snapshots")
    .maybeSingle();
  const snaps = (snapData?.value as Record<string, any>) || {};

  // Skip tokens that already had a bleed signal fire in the last 6h
  const recentCutoff = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const { data: recentBleeds } = await sb
    .from("signals")
    .select("token_address")
    .eq("kind", "bleed")
    .gte("detected_at", recentCutoff);
  const alreadyFired = new Set((recentBleeds || []).map((r: any) => r.token_address));

  // Build candidate list: tokens where snapshot is old enough AND has a holder count
  type Candidate = { addr: string; symbol: string | null; oldHolders: number; oldAt: string };
  const candidatesPre: Candidate[] = [];
  for (const [addr, snap] of Object.entries(snaps) as any) {
    if (alreadyFired.has(addr)) continue;
    if (!snap?.ts || typeof snap.holders !== "number" || snap.holders <= 0) continue;
    const ageMin = (Date.now() - new Date(snap.ts).getTime()) / 60000;
    if (ageMin < MIN_AGE_MIN) continue;
    candidatesPre.push({ addr, symbol: snap.symbol || null, oldHolders: snap.holders, oldAt: snap.ts });
  }
  if (!candidatesPre.length) return [];

  const candidates: SignalCandidate[] = [];
  for (const c of candidatesPre.slice(0, MAX_PER_RUN)) {
    const meta = await safeTokenOverview(c.addr).catch(() => null);
    // Same Helius fallback as stealth — bleed needs to fire on fresh mints too.
    let currentHolders: number | null = null;
    if (meta && typeof meta.holder === "number" && meta.holder > 0) {
      currentHolders = meta.holder;
    } else {
      currentHolders = await liveHolderCount(c.addr);
    }
    if (currentHolders == null || currentHolders <= 0) continue;

    const drop = c.oldHolders - currentHolders;
    const dropPct = (drop / c.oldHolders) * 100;
    if (dropPct < BLEED_DROP_PCT) continue;

    // Liq/mcap gates only when Birdeye has the token — bleed on a "dead"
    // unindexed token is suspicious. So we DO require Birdeye meta for bleed
    // (unlike stealth where missing meta is OK).
    if (!meta) continue;
    if ((meta.liquidity ?? 0) < MIN_LIQ) continue;
    if ((meta.marketCap ?? 0) < MIN_MCAP) continue;

    // The growth_pct field is reused as the (negative) drop pct — UI rendering
    // can branch on kind="bleed" to label correctly.
    candidates.push({
      token_address: c.addr,
      token_symbol: meta.symbol || c.symbol,
      token_name: meta.name || null,
      buyers: [],
      buyer_count: 0,
      combined_volume_usd: 0,
      first_buy_time: new Date(),
      buyer_ranks: [],
      growth_pct: -dropPct, // negative = bleed
      old_holder_count: c.oldHolders,
      current_holder_count: currentHolders,
      old_signal_at: c.oldAt
    });

    console.log(
      `[bleed] ${meta.symbol || c.addr.slice(0, 8)} holders ${c.oldHolders} → ${currentHolders} (-${dropPct.toFixed(1)}%) | liq=$${meta.liquidity?.toFixed(0)} mcap=$${meta.marketCap?.toFixed(0)}`
    );
  }

  return candidates;
}

/**
 * Pump.fun → Raydium GRADUATION detector.
 *
 * On Solana memecoin world, "graduation" = a pump.fun bonding-curve token
 * crosses the ~$69K mcap threshold, the curve closes, and ~85 SOL gets
 * deposited into a freshly-minted Raydium pool. Trading moves from bonding
 * curve to AMM. Canonical bullish event — historically the moment alpha
 * traders front-run hardest.
 *
 * Detection signal: a pump-suffix mint in our pool that wasn't graduated
 * before (no prior liquidity OR no prior graduation signal) suddenly has
 * meaningful Raydium liquidity (>= $50k) AND meaningful mcap (>= $60k).
 *
 * One-shot per token: once we fire, the signals table dedup prevents a
 * second graduation alert.
 */
export async function detectGraduations(): Promise<SignalCandidate[]> {
  const sb = adminClient();
  // Pump.fun graduates at ~$69k mcap and deposits ~$12k liquidity to Raydium.
  // Most tokens never grow past $50k liq — they peak at graduation. Setting
  // thresholds to match real-world graduation moment lets us catch the event
  // itself, not just tokens that pumped well past graduation.
  const minLiq = parseFloat(process.env.GRADUATION_MIN_LIQUIDITY || "10000");
  const minMcap = parseFloat(process.env.GRADUATION_MIN_MCAP || "40000");
  const maxPerRun = parseInt(process.env.GRADUATION_MAX_PER_RUN || "20");

  // Load snapshot pool — pump.fun tokens are addresses ending in "pump"
  const { data: snapData } = await sb
    .from("app_state")
    .select("value")
    .eq("key", "holder_snapshots")
    .maybeSingle();
  const snaps = (snapData?.value as Record<string, any>) || {};
  const pumpAddrs = Object.keys(snaps).filter((a) => a.toLowerCase().endsWith("pump"));

  if (!pumpAddrs.length) return [];

  // Skip tokens we've already fired graduation for
  const { data: priorGrads } = await sb
    .from("signals")
    .select("token_address")
    .eq("kind", "graduation");
  const alreadyFired = new Set((priorGrads || []).map((r: any) => r.token_address));

  // Genuine fresh graduation = (a) we discovered this token recently (within
  // last 12 HOURS, via pump-scan picking up its mint) AND (b) the baseline
  // snapshot recorded a SMALL holder count (<1000), meaning the token was
  // still on the bonding curve when we first saw it. Combined, this filter
  // rejects established post-graduation tokens that we just happened to add
  // to the pool.
  // (Bumped from 60 min — pump.fun graduations frequently take many hours,
  // and the 60-min window made the detector miss every real graduation.)
  const FRESH_MS = 12 * 60 * 60 * 1000;
  const SMALL_BASELINE_HOLDERS = 1000;
  const fresh = pumpAddrs.filter((a) => {
    const snap = snaps[a];
    if (!snap?.ts) return false;
    if (Date.now() - new Date(snap.ts).getTime() >= FRESH_MS) return false;
    if (typeof snap.holders === "number" && snap.holders >= SMALL_BASELINE_HOLDERS) return false;
    return true;
  });
  const eligible = fresh.filter((a) => !alreadyFired.has(a)).slice(0, maxPerRun);
  if (!eligible.length) return [];

  const candidates: SignalCandidate[] = [];

  for (const addr of eligible) {
    const meta = await safeTokenOverview(addr).catch(() => null);
    if (!meta) continue;
    const liq = meta.liquidity ?? 0;
    const mcap = meta.marketCap ?? 0;
    if (liq < minLiq) continue;
    if (mcap < minMcap) continue;

    candidates.push({
      token_address: addr,
      token_symbol: meta.symbol || snaps[addr]?.symbol || addr.slice(0, 6),
      token_name: meta.name || null,
      buyers: [],
      buyer_count: 0,
      combined_volume_usd: meta.v24hUSD || 0,
      first_buy_time: new Date(),
      buyer_ranks: []
    });
    console.log(
      `[graduation] ${meta.symbol || addr.slice(0, 8)} liq=$${liq.toFixed(0)} mcap=$${mcap.toFixed(0)} — pump.fun → Raydium`
    );
  }

  return candidates;
}

export function scoreSignal(c: SignalCandidate): number {
  // buyer_weight: sum of 1/sqrt(rank) — rank 1 = 1.0, rank 10 = 0.32, rank 50 = 0.14, rank 100 = 0.10
  const buyerWeight = c.buyer_ranks.reduce((s, r) => s + 1 / Math.sqrt(Math.max(1, r)), 0);
  // Bonus: extra weight if top buyer is elite (rank ≤ 10)
  const eliteBonus = c.buyer_ranks.some((r) => r <= 10) ? 1.5 : c.buyer_ranks.some((r) => r <= 25) ? 0.75 : 0;
  // volume_weight: logarithmic, $1k → 0.6, $10k → 0.8, $100k → 1.0
  const volumeWeight = Math.log10(1 + c.combined_volume_usd) / 5;
  // recency: decays over 30 min — signals older than 1h score < 0.33
  const minsSince = (Date.now() - c.first_buy_time.getTime()) / 60000;
  const recencyWeight = 1 / (1 + minsSince / 30);
  const raw = 30 * (buyerWeight + eliteBonus) + 20 * volumeWeight + 50 * recencyWeight;
  return Math.max(0, Math.min(100, raw));
}

export async function persistSignals(
  candidates: SignalCandidate[],
  side: "buy" | "sell" | "stealth" | "graduation" | "bleed" = "buy",
  /**
   * Cross-validation bypass: tokens with active stealth signals get the
   * cluster (buy) liquidity/mcap/24h-vol gate waived AND a relaxed score
   * threshold of 10. The pattern "stealth predicted, smart wallets confirmed"
   * is valuable regardless of dollar size — small confirming buys on a fresh
   * pump.fun mint are exactly what we want to surface as cross-validation.
   * Standalone clusters (token not in the set) keep the strict gates.
   */
  bypassQualityForAddrs: Set<string> = new Set()
) {
  const sb = adminClient();
  const inserted: number[] = [];
  // 2026-05-12: dropped 35 → 30 after 15h drought. The candidate pool was
  // clustering at 31-34 (rank-pushed-down top wallets, modest volume), so
  // the 35 floor was eating every fresh signal. 30 still gates out the 20s
  // (which are mostly low-rank chatter) while letting the genuine 2-of-50
  // clusters back through.
  const minScore = parseFloat(process.env.SIGNAL_MIN_SCORE || "30");
  // Reverted to last week's threshold — Tier-1's 65 was killing signal flow.
  const stealthMinScore = parseFloat(process.env.STEALTH_MIN_SCORE || "51");
  const kind = side;

  for (const c of candidates) {
    // Defensive: cluster (buy/sell) signals MUST have at least one buyer.
    // Stealth and graduation legitimately fire with 0 buyers (holder-data
    // driven), but buy/sell with 0 means upstream bug — drop it.
    if ((side === "buy" || side === "sell") && (c.buyer_count || 0) < 1) {
      console.log(`[persistSignals] skip ${c.token_symbol || c.token_address.slice(0,8)} — kind=${side} but buyer_count=0`);
      continue;
    }

    // Stealth signals score by holder growth %, not buyer cluster strength.
    // Baseline 50 + growth%, capped at 95. So 10% growth = 60 (STRONG), 25% = 75
    // (CONVICTION), 50% = 95 (max). This puts genuine accumulation patterns
    // into the postable tier.
    const score = side === "stealth"
      ? Math.max(0, Math.min(95, 50 + (c.growth_pct || 0)))
      : side === "graduation"
        ? 80 // graduation is a binary event — always high-conviction
        : side === "bleed"
          ? Math.max(0, Math.min(95, 50 + Math.abs(c.growth_pct || 0))) // bleed score scales with drop magnitude
          : scoreSignal(c);
    // Cross-validation: when token has active stealth, lower buy score floor
    // to 10 so small confirming clusters can fire and activate the pattern.
    const isCrossValBuy = side === "buy" && bypassQualityForAddrs.has(c.token_address);
    const threshold = side === "stealth" ? stealthMinScore : side === "graduation" ? 0 : side === "bleed" ? 51 : isCrossValBuy ? 10 : minScore;
    if (score < threshold) {
      console.log(`[persistSignals] skip ${c.token_symbol || c.token_address.slice(0,8)} score=${score.toFixed(1)} < threshold=${threshold} (kind=${kind})`);
      continue;
    }

    // Dedupe: skip if we already emitted a same-kind signal for this token in last 6 hours
    const since = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
    const { data: dup } = await sb
      .from("signals")
      .select("id")
      .eq("token_address", c.token_address)
      .eq("kind", kind)
      .gte("detected_at", since)
      .limit(1);
    if (dup && dup.length) {
      console.log(`[persistSignals] skip ${c.token_symbol || c.token_address.slice(0,8)} dedup (recent signal exists)`);
      continue;
    }

    // Race-condition guard: also reject if ANY signal (any kind) for this
    // token was inserted in last 60 seconds. Catches concurrent invocations
    // (poll-wallets chain + scheduled cron firing simultaneously) where
    // both pass the 6h dedup before either inserts.
    const raceWindow = new Date(Date.now() - 60 * 1000).toISOString();
    const { data: raceDup } = await sb
      .from("signals")
      .select("id")
      .eq("token_address", c.token_address)
      .gte("detected_at", raceWindow)
      .limit(1);
    if (raceDup && raceDup.length) {
      console.log(`[persistSignals] skip ${c.token_symbol || c.token_address.slice(0,8)} race-window (signal in last 60s)`);
      continue;
    }

    // CACHE LAYER: reuse recent meta to save Birdeye CUs.
    // If we have a signal for this token from the last 30 min with valid meta,
    // reuse it instead of calling Birdeye again. Token meta (liq/mcap/vol)
    // doesn't shift dramatically in a 30-min window.
    const cacheCutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const { data: cachedSig } = await sb
      .from("signals")
      .select("token_symbol, token_name, meta")
      .eq("token_address", c.token_address)
      .gte("detected_at", cacheCutoff)
      .order("detected_at", { ascending: false })
      .limit(1);

    let meta: any = null;
    if (cachedSig?.[0]?.meta?.liquidity && cachedSig[0].token_symbol) {
      // Reuse cached meta — saves a Birdeye call
      meta = {
        symbol: cachedSig[0].token_symbol,
        name: cachedSig[0].token_name,
        liquidity: cachedSig[0].meta.liquidity,
        marketCap: cachedSig[0].meta.marketCap,
        v24hUSD: cachedSig[0].meta.v24hUSD,
        priceChange24hPercent: cachedSig[0].meta.priceChange24h,
        price: cachedSig[0].meta.price,
        holder: cachedSig[0].meta.holderCount
      };
    } else {
      // No recent cache — fetch from Birdeye
      meta = await safeTokenOverview(c.token_address).catch(() => null);
    }

    // Sanity check: Birdeye sometimes returns garbage liquidity values
    // (sub-dollar fractions like 0.0002 for tokens with $300K+ daily volume).
    // Treat these as missing so DexScreener fallback fires. Real-life pump.fun
    // bonding-curve tokens also have sub-$1k liq pre-graduation, but never
    // sub-$1 with simultaneous $K+ daily volume.
    const liqLooksGarbage = meta?.liquidity != null && meta.liquidity < 1 && (meta?.v24hUSD ?? 0) > 1000;
    if (liqLooksGarbage && meta) {
      meta.liquidity = null;
    }

    // DexScreener fallback for liq/mcap/price when Birdeye is missing data —
    // tracks pump.fun bonding curves and Raydium pools faster than Birdeye for
    // fresh mints. Also fills gaps when Birdeye has the token but holder/price
    // aren't populated yet.
    if (!meta || meta.liquidity == null || meta.marketCap == null) {
      try {
        const { dexScreenerStats } = await import("./dexscreener");
        const dex = await dexScreenerStats(c.token_address);
        if (dex) {
          meta = {
            symbol: meta?.symbol || dex.symbol || c.token_symbol,
            name: meta?.name || c.token_name,
            decimals: meta?.decimals ?? 6,
            address: c.token_address,
            liquidity: meta?.liquidity ?? dex.liquidity,
            marketCap: meta?.marketCap ?? dex.marketCap,
            v24hUSD: meta?.v24hUSD ?? dex.v24hUSD,
            priceChange24hPercent: meta?.priceChange24hPercent ?? dex.priceChange24hPercent,
            price: meta?.price ?? dex.priceUsd,
            holder: meta?.holder
          };
        }
      } catch {}
    }

    // Require meta to persist — for cluster/elite/bleed signals, we need
    // symbol+liq+mcap to verify the token isn't garbage. TWO exceptions:
    //   1) STEALTH — it fires on fresh pump.fun mints Birdeye doesn't index
    //      yet. Uses symbol from our snapshot pool (Helius getAsset). The
    //      holder-growth pattern itself IS the signal.
    //   2) CROSS-VALIDATION BUY — when stealth already fired on this token,
    //      the same Birdeye-unindexed pump.fun mint is now seeing 2+ smart
    //      wallets confirm. This is the textbook cross-val moment and we
    //      explicitly want it logged. Use the candidate's symbol from the
    //      trade row (smart-wallet trade carries the symbol).
    //      BUG FIX 2026-05-13: cross-val buys were dropped here before the
    //      bypass could save them, so user-visible cross-val confirmations
    //      were not being persisted. Stealth → cluster pattern was happening
    //      but never appearing on the site.
    if (!meta || !meta.symbol) {
      const allowFresh =
        (side === "stealth" && c.token_symbol) ||
        (isCrossValBuy && c.token_symbol);
      if (allowFresh) {
        meta = { symbol: c.token_symbol, name: c.token_name, liquidity: null, marketCap: null };
      } else {
        console.log(`[persistSignals] skip ${c.token_address.slice(0,8)} — no Birdeye meta (rate limit or unindexed token)`);
        continue;
      }
    }

    // GUARD: reject the safeTokenOverview address-slice fallback. When Birdeye
    // returns nothing real, that wrapper synthesizes { symbol: address.slice(0,4) }.
    // Those tokens are typically pump.fun ones not yet indexed — almost always
    // garbage from a signal-quality standpoint and they ship as "$2tXp" in alerts.
    if (c.token_address.toLowerCase().startsWith((meta.symbol || "").toLowerCase()) && meta.symbol.length <= 8) {
      console.log(`[persistSignals] skip ${c.token_address.slice(0,8)} — address-slice symbol fallback (token unindexed by Birdeye)`);
      continue;
    }

    // Final symbol check after meta lookup — Birdeye returns the canonical symbol,
    // which is more reliable than what was stored in the trade row at swap time.
    // This catches LSDs and stablecoins where the trade row had null/wrong symbol.
    const canonicalSymbol = meta?.symbol || c.token_symbol;
    if (isLikelyQuoteToken(canonicalSymbol)) {
      console.log(`[persistSignals] skip ${canonicalSymbol || c.token_address.slice(0,8)} — quote/LSD/stablecoin token`);
      continue;
    }

    // Quality filters: skip dust tokens. ALSO skip when the field is missing
    // (Birdeye returns null for unindexed/rugged tokens — those bypassed the
    // gate before because `null < N` is false).
    // STEALTH bypasses these — its detector already applied stealth-specific
    // floors ($0 liq / $10k mcap), and pump.fun bonding-curve tokens have
    // $0 DEX liq by design.
    // Stealth bypasses gates entirely (its own detector applies stealth-specific floors).
    // Cross-validation buy bypasses gates too — when stealth already fired on this
    // token, ANY confirming cluster proves the pattern, regardless of token size.
    if (side !== "stealth" && !isCrossValBuy) {
      const minLiq = parseFloat(process.env.SIGNAL_MIN_LIQUIDITY || "25000");
      const minVol = parseFloat(process.env.SIGNAL_MIN_24H_VOL || "5000");
      const minMcap = parseFloat(process.env.SIGNAL_MIN_MARKETCAP || "50000");
      // Price ceiling removed — was rejecting valid late-entry signals. Will
      // re-add after Sprint 4 with actual PnL data backing the threshold.

      if (meta?.liquidity == null || meta.liquidity < minLiq) {
        console.log(`[persistSignals] skip ${canonicalSymbol || c.token_address.slice(0,8)} liquidity=${meta?.liquidity} < minLiq=${minLiq} (or null)`);
        continue;
      }
      if (meta?.marketCap == null || meta.marketCap < minMcap) {
        console.log(`[persistSignals] skip ${canonicalSymbol || c.token_address.slice(0,8)} mcap=${meta?.marketCap} < minMcap=${minMcap} (or null)`);
        continue;
      }
      if (meta?.v24hUSD != null && meta.v24hUSD < minVol) {
        console.log(`[persistSignals] skip ${canonicalSymbol || c.token_address.slice(0,8)} 24hVol=${meta.v24hUSD} < minVol=${minVol}`);
        continue;
      }
    }

    // Reuse cached topHolderPct if available (saves another Birdeye call)
    let topHolderPct: number | null = cachedSig?.[0]?.meta?.topHolderPct ?? null;
    if (topHolderPct == null) {
      try {
        const h = await tokenHolders(c.token_address, 10);
        const top = h.items.slice(0, 10).reduce((s, x) => s + (x.uiAmount || 0), 0);
        const total = h.items.reduce((s, x) => s + (x.uiAmount || 0), 0);
        topHolderPct = total > 0 ? (top / total) * 100 : null;
      } catch {}
    }

    // Rug filter: skip if top 10 wallets hold >60% of supply (high concentration = rug risk).
    // EXCEPTION: cross-validation buys bypass this — when stealth already fired on the
    // token, the holder concentration is offset by the smart-money endorsement (multiple
    // top-PnL wallets confirming buy). Common for fresh pump.fun mints where launchers
    // hold large stake by design; what matters is that smart money validated the entry.
    if (topHolderPct != null && topHolderPct > 60 && !isCrossValBuy) {
      console.log(`[persistSignals] skip ${c.token_symbol || c.token_address.slice(0,8)} topHolderPct=${topHolderPct.toFixed(1)}% > 60% (rug risk)`);
      continue;
    }

    // No buyer-rank gate: agreement of 2+ tracked wallets is itself the signal.
    // Per-wallet quality was vetted at import (Birdeye gainers-losers leaderboards);
    // independent agreement on a token is what we're trying to surface.

    // Holder delta: compare current holder count to a signal for the same token
    // from ~24h ago. Holder growth = adoption signal that price charts can't show.
    // (Birdeye Token Holder Chart API requires a higher tier — we approximate using
    // our own signal history, which gives us a useful 24h delta after backfill.)
    const holderCount: number | null = meta?.holder ?? null;
    let holderDelta24h: number | null = null;
    let holderDeltaPct24h: number | null = null;
    if (holderCount != null) {
      const dayAgoFrom = new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString();
      const dayAgoTo = new Date(Date.now() - 22 * 60 * 60 * 1000).toISOString();
      const { data: oldSig } = await sb
        .from("signals")
        .select("meta")
        .eq("token_address", c.token_address)
        .gte("detected_at", dayAgoFrom)
        .lte("detected_at", dayAgoTo)
        .order("detected_at", { ascending: false })
        .limit(1);
      const oldCount = oldSig?.[0]?.meta?.holderCount;
      if (typeof oldCount === "number" && oldCount > 0) {
        holderDelta24h = holderCount - oldCount;
        holderDeltaPct24h = (holderDelta24h / oldCount) * 100;
      }
    }

    const { data, error } = await sb
      .from("signals")
      .insert({
        token_address: c.token_address,
        token_symbol: meta?.symbol || c.token_symbol,
        token_name: meta?.name || c.token_name,
        score,
        kind,
        buyers: c.buyers,
        buyer_count: c.buyer_count,
        combined_volume_usd: c.combined_volume_usd,
        price_at_signal: meta?.price ?? null,
        price_now: meta?.price ?? null,
        meta: {
          liquidity: meta?.liquidity,
          marketCap: meta?.marketCap,
          v24hUSD: meta?.v24hUSD,
          priceChange24h: meta?.priceChange24hPercent,
          topHolderPct,
          buyerRanks: c.buyer_ranks,
          holderCount,
          holderDelta24h,
          holderDeltaPct24h,
          // Stealth-specific (only populated when kind="stealth")
          stealthGrowthPct: c.growth_pct,
          stealthOldHolders: c.old_holder_count,
          stealthCurrentHolders: c.current_holder_count,
          stealthOldSignalAt: c.old_signal_at
        }
      })
      .select("id")
      .single();
    if (!error && data) inserted.push(data.id);
  }

  return inserted;
}
