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
  txns?: { m5?: { buys?: number; sells?: number }; h1?: { buys?: number; sells?: number } };
};

/** The most liquid Solana pair with at least $100 of liquidity, or null. */
function mainPair(body: unknown): Pair | null {
  const pairs = ((body as { pairs?: Pair[] } | null)?.pairs ?? []).filter(
    (p) => (p.chainId ?? "solana") === "solana" && (p.liquidity?.usd ?? 0) >= 100
  );
  if (!pairs.length) return null;
  pairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
  return pairs[0];
}

/**
 * Typical one-hour move in percent, from the most liquid pair's price changes
 * over 5 minutes, 1 hour and 6 hours. Each window is scaled to one hour as a
 * random walk would (5m × √12, 6h ÷ √6) and the largest is used, so a token
 * that just spiked isn't treated as calm. Null when there's no usable pair.
 */
export function hourlyVolPct(body: unknown): number | null {
  const pair = mainPair(body);
  if (!pair) return null;
  const pc = pair.priceChange ?? {};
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

// ─── order flow ──────────────────────────────────────────────────────────────

/** Buy and sell transaction counts of the most liquid pair, over 5 minutes and 1 hour. */
export type TxnCounts = { m5?: { buys: number; sells: number }; h1?: { buys: number; sells: number } };

export function txnCounts(body: unknown): TxnCounts | null {
  const pair = mainPair(body);
  if (!pair) return null;
  const pick = (w: unknown) => {
    const b = Number((w as { buys?: unknown } | undefined)?.buys);
    const s = Number((w as { sells?: unknown } | undefined)?.sells);
    return Number.isFinite(b) && Number.isFinite(s) && b >= 0 && s >= 0 ? { buys: b, sells: s } : undefined;
  };
  const out: TxnCounts = { m5: pick(pair.txns?.m5), h1: pick(pair.txns?.h1) };
  return out.m5 || out.h1 ? out : null;
}

/**
 * Sellers' share of recent trades, in percent: the last 5 minutes when they
 * hold at least minTxns trades, otherwise the last hour. Null when neither
 * window has enough trades to say anything.
 */
export function sellSharePct(t: TxnCounts | null | undefined, minTxns: number): { pct: number; window: "5m" | "1h"; txns: number } | null {
  if (!t) return null;
  for (const [w, c] of [["5m", t.m5], ["1h", t.h1]] as const) {
    if (!c) continue;
    const n = c.buys + c.sells;
    if (n > 0 && n >= minTxns) return { pct: Math.round((c.sells / n) * 1000) / 10, window: w, txns: n };
  }
  return null;
}

/**
 * Looks up a token's hourly move and trade counts in one DexScreener request,
 * cached so "both" mode's two buys and the recorder share it.
 */
export function createMarketLookup(cacheMs = 60_000) {
  const cache = new Map<string, { at: number; snap: MarketSnapshot }>();
  return async function lookup(tokenAddress: string): Promise<MarketSnapshot> {
    const hit = cache.get(tokenAddress);
    if (hit && Date.now() - hit.at < cacheMs) return hit.snap;
    let snap: MarketSnapshot = { vol: null, txns: null };
    try {
      const r = await fetchWithTimeout(`https://api.dexscreener.com/latest/dex/tokens/${tokenAddress}`);
      if (r.ok) {
        const body = await r.json();
        snap = { vol: hourlyVolPct(body), txns: txnCounts(body) };
      }
    } catch {
      snap = { vol: null, txns: null };
    }
    if (snap.vol != null || snap.txns != null) cache.set(tokenAddress, { at: Date.now(), snap });
    return snap;
  };
}

export type MarketSnapshot = { vol: number | null; txns: TxnCounts | null };
