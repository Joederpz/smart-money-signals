/**
 * Volatility-scaled stops.
 *
 * A fixed 20% stop is too tight for a token that swings 80% an hour (noise
 * stops you out before the move) and too loose for one that swings 10% (you
 * give back more than you need to). This module estimates how much a token
 * normally moves in an hour from DexScreener's free price-change fields and
 * sizes the stop-loss and trailing stop to it, inside fixed bounds.
 */
import { fetchWithTimeout } from "./http.js";

type Pair = {
  chainId?: string;
  liquidity?: { usd?: number };
  priceChange?: { m5?: number; h1?: number; h6?: number };
};

/**
 * Typical one-hour move in percent, from the most liquid pair's price changes
 * over 5 minutes, 1 hour and 6 hours. Each window is scaled to one hour as a
 * random walk would (5m × √12, 6h ÷ √6) and the largest is used, so a token
 * that just spiked isn't treated as calm. Null when there's no usable pair.
 */
export function hourlyVolPct(body: unknown): number | null {
  const pairs = ((body as { pairs?: Pair[] } | null)?.pairs ?? []).filter(
    (p) => (p.chainId ?? "solana") === "solana" && (p.liquidity?.usd ?? 0) >= 100
  );
  if (!pairs.length) return null;
  pairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
  const pc = pairs[0].priceChange ?? {};
  const scaled: number[] = [];
  const add = (v: unknown, k: number) => {
    const n = Number(v);
    if (v != null && Number.isFinite(n)) scaled.push(Math.abs(n) * k);
  };
  add(pc.m5, Math.sqrt(12));
  add(pc.h1, 1);
  add(pc.h6, 1 / Math.sqrt(6));
  if (!scaled.length) return null;
  return Math.max(...scaled);
}

export type VolStopOpts = {
  /** Stop-loss = slMult × hourly move, clamped to slMin..slMax. */
  slMult: number;
  slMin: number;
  slMax: number;
  /** Trailing stop = trailMult × hourly move, clamped to trailMin..trailMax. */
  trailMult: number;
  trailMin: number;
  trailMax: number;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round1 = (v: number) => Math.round(v * 10) / 10;

/** Stop sizes in percent for a token with this hourly move. */
export function volStops(volPct: number, o: VolStopOpts): { slPct: number; trailPct: number } {
  return {
    slPct: round1(clamp(volPct * o.slMult, o.slMin, o.slMax)),
    trailPct: round1(clamp(volPct * o.trailMult, o.trailMin, o.trailMax))
  };
}

/** Looks up a token's hourly move, cached so "both" mode's two buys share one request. */
export function createVolLookup(cacheMs = 60_000) {
  const cache = new Map<string, { at: number; vol: number | null }>();
  return async function lookup(tokenAddress: string): Promise<number | null> {
    const hit = cache.get(tokenAddress);
    if (hit && Date.now() - hit.at < cacheMs) return hit.vol;
    let vol: number | null = null;
    try {
      const r = await fetchWithTimeout(`https://api.dexscreener.com/latest/dex/tokens/${tokenAddress}`);
      if (r.ok) vol = hourlyVolPct(await r.json());
    } catch {
      vol = null;
    }
    if (vol != null) cache.set(tokenAddress, { at: Date.now(), vol });
    return vol;
  };
}
