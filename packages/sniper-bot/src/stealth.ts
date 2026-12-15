/**
 * Stealth-accumulation detector for standalone mode.
 *
 * The thesis: a token where the holder count is growing (people accumulating)
 * while the price stays relatively flat = smart money buying quietly before
 * a pump. The site's stealth detector was the strongest signal kind in
 * backtest (32.9% TP-hit rate vs 13.9% for cluster).
 *
 * How we reconstruct it standalone:
 *   - Sample holder count + price from Birdeye token_overview, per token
 *     we've seen a trade on, every SAMPLE_INTERVAL_MS (default 5 min).
 *   - Keep last LOOKBACK_HOURS of snapshots per token in memory.
 *   - Fire when growth ≥ MIN_GROWTH_PCT AND price ratio stays within
 *     PRICE_FLAT_RATIO bounds (no pump yet — that's the alpha window).
 *
 * CU cost: one token_overview call (~3 CU) per tracked token per 5 min.
 * With ~500 unique tokens in the trade buffer → ~6k CU/hr extra. Plus the
 * existing trader-endpoint poll. Stays well under free-tier monthly budget
 * for a single key (~30k CU/day).
 */
import { buffer } from "./poll.js";
import type { LocalSignal } from "./detect.js";
import { fetchWithTimeout } from "./http.js";

type Snapshot = { ts: number; holders: number; price: number | null; symbol: string | null };

const SAMPLE_INTERVAL_MS = 5 * 60 * 1000;
const LOOKBACK_HOURS = parseFloat(process.env.STEALTH_LOOKBACK_HOURS ?? "2");
const MIN_GROWTH_PCT = parseFloat(process.env.STEALTH_MIN_GROWTH_PCT ?? "3");
const PRICE_FLAT_MAX_RATIO = 1.5; // upper bound — price up >50% means not stealth, real pump
const PRICE_FLAT_MIN_RATIO = 0.5; // lower bound — price down >50% means not stealth, dump
const MAX_TRACKED_TOKENS = 500;

const history = new Map<string, Snapshot[]>(); // tokenAddress -> ordered snapshots (oldest first)
const lastSampledAt = new Map<string, number>(); // tokenAddress -> last sample ts
const stealthFired = new Map<string, number>(); // dedup: tokenAddress -> last fire ts
const STEALTH_DEDUP_MS = 6 * 60 * 60 * 1000;

let cursorTokens: string[] = []; // round-robin through tokens we've seen
let cursorIdx = 0;

/**
 * Returns the next batch of tokens to sample on this tick. Spreads sampling
 * across ticks so we don't burst the Birdeye rate limit. Uses tokens from
 * the bot's trade buffer as the "universe" — anything our wallets have
 * touched recently is worth watching for stealth.
 */
function selectSampleBatch(batchSize: number): string[] {
  // Refresh cursor universe periodically — tokens drop out of the buffer naturally as it ages
  const allInBuffer = new Set<string>();
  for (const t of buffer.recent(Date.now() - LOOKBACK_HOURS * 3600 * 1000)) {
    allInBuffer.add(t.tokenAddress);
    if (allInBuffer.size >= MAX_TRACKED_TOKENS) break;
  }
  // Reset cursor if universe changed significantly
  if (Math.abs(cursorTokens.length - allInBuffer.size) > 50 || cursorTokens.length === 0) {
    cursorTokens = [...allInBuffer];
    cursorIdx = 0;
  }
  if (cursorTokens.length === 0) return [];

  // Pick tokens whose last sample was longest ago (or never)
  const candidates: { addr: string; lastTs: number }[] = cursorTokens.map((addr) => ({
    addr,
    lastTs: lastSampledAt.get(addr) ?? 0
  }));
  candidates.sort((a, b) => a.lastTs - b.lastTs);
  // Filter: don't re-sample within SAMPLE_INTERVAL_MS
  const now = Date.now();
  const dueForSample = candidates.filter((c) => now - c.lastTs >= SAMPLE_INTERVAL_MS);
  return dueForSample.slice(0, batchSize).map((c) => c.addr);
}

async function sampleToken(addr: string, apiKey: string): Promise<Snapshot | null> {
  try {
    const r = await fetchWithTimeout(`https://public-api.birdeye.so/defi/token_overview?address=${addr}`, {
      headers: { "x-api-key": apiKey, "x-chain": "solana" }
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { success?: boolean; data?: any };
    if (!j.success || !j.data) return null;
    const holders = Number(j.data.holder ?? 0);
    if (!holders || holders <= 0) return null;
    const price = typeof j.data.price === "number" ? j.data.price : null;
    const symbol = j.data.symbol || null;
    return { ts: Date.now(), holders, price, symbol };
  } catch {
    return null;
  }
}

/**
 * Sample N tokens, push snapshots, return any stealth signals detected.
 * Call this from the main loop on each tick.
 */
export async function sampleAndDetectStealth(opts: {
  apiKey: string;
  batchSize: number;
}): Promise<{ sampled: number; signals: LocalSignal[] }> {
  if (!opts.apiKey) return { sampled: 0, signals: [] };
  const batch = selectSampleBatch(opts.batchSize);
  if (batch.length === 0) return { sampled: 0, signals: [] };

  const fresh: LocalSignal[] = [];
  let sampled = 0;
  for (const addr of batch) {
    const snap = await sampleToken(addr, opts.apiKey);
    lastSampledAt.set(addr, Date.now());
    if (!snap) continue;
    sampled++;
    const hist = history.get(addr) || [];
    hist.push(snap);
    // Prune anything older than lookback window
    const cutoff = Date.now() - LOOKBACK_HOURS * 3600 * 1000;
    while (hist.length > 0 && hist[0]!.ts < cutoff) hist.shift();
    history.set(addr, hist);

    // Detection: need at least 2 snapshots
    if (hist.length < 2) continue;
    // Skip if recently fired
    const lastFired = stealthFired.get(addr) ?? 0;
    if (Date.now() - lastFired < STEALTH_DEDUP_MS) continue;

    const oldest = hist[0]!;
    const newest = snap;
    const ageMin = (newest.ts - oldest.ts) / 60000;
    if (ageMin < 10) continue; // need at least 10 min of history before judging

    const growthPct = ((newest.holders - oldest.holders) / oldest.holders) * 100;
    if (growthPct < MIN_GROWTH_PCT) continue;

    // Price-flat gate — if price already pumped, it's not stealth
    if (oldest.price && newest.price && oldest.price > 0) {
      const ratio = newest.price / oldest.price;
      if (ratio > PRICE_FLAT_MAX_RATIO || ratio < PRICE_FLAT_MIN_RATIO) continue;
    }

    // Mirror site's stealth scoring: baseline 50 + growth%, capped at 95
    const score = Math.max(50, Math.min(95, 50 + growthPct));

    fresh.push({
      id: `${addr}:stealth:${Math.floor(newest.ts / 60000)}`,
      tokenAddress: addr,
      tokenSymbol: newest.symbol,
      kind: "stealth" as any,
      score,
      detectedAtMs: newest.ts,
      buyerCount: 0,
      combinedVolumeUsd: 0,
      buyers: [],
      topBuyerRank: 9999,
      priceAtSignal: newest.price
    });
    stealthFired.set(addr, Date.now());
  }
  return { sampled, signals: fresh };
}

export function stealthStats() {
  return {
    tracked: history.size,
    fired: stealthFired.size,
    cursorSize: cursorTokens.length
  };
}
