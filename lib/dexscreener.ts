/**
 * DexScreener price/liquidity fallback for tokens Birdeye doesn't index yet.
 *
 * DexScreener (https://docs.dexscreener.com) tracks pump.fun bonding curves
 * and Raydium pools faster than Birdeye for fresh mints. Free public API.
 * Used as a third-tier fallback after Birdeye → Helius for holder count,
 * to fill liquidity/mcap/price on freshly-fired stealth signals.
 */

export type DexScreenerStats = {
  liquidity: number | null;
  marketCap: number | null;
  priceUsd: number | null;
  v24hUSD: number | null;
  priceChange24hPercent: number | null;
  symbol?: string | null;
};

/**
 * Returns DexScreener-derived stats for a token mint, or null if no pairs exist.
 * Picks the highest-liquidity pair when multiple are returned.
 */
export async function dexScreenerStats(address: string): Promise<DexScreenerStats | null> {
  try {
    const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${address}`, {
      headers: { accept: "application/json" },
      next: { revalidate: 180 } // 3 min cache — pump.fun tokens move fast, but signal-page renders share the cache
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { pairs?: any[] };
    const pairs = j.pairs || [];
    if (!pairs.length) return null;
    // Pick the pair with the highest USD liquidity (multiple DEXes possible)
    const best = pairs.reduce((acc, p) =>
      (p?.liquidity?.usd ?? 0) > (acc?.liquidity?.usd ?? 0) ? p : acc
    , pairs[0]);
    return {
      liquidity: best?.liquidity?.usd ?? null,
      marketCap: best?.marketCap ?? best?.fdv ?? null,
      priceUsd: best?.priceUsd ? parseFloat(best.priceUsd) : null,
      v24hUSD: best?.volume?.h24 ?? null,
      priceChange24hPercent: best?.priceChange?.h24 ?? null,
      symbol: best?.baseToken?.symbol ?? null
    };
  } catch {
    return null;
  }
}
