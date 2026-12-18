/**
 * In-process signal detection. Mirrors the site's cluster + elite-single
 * detectors (lib/signals.ts on the dashboard) using only the in-memory
 * trade buffer the bot fills via polling. No DB, no Birdeye for detection
 * itself (only the upstream poller consumes Birdeye CU).
 *
 * Stealth + graduation skipped — they need holder snapshots (Helius enhanced
 * API, separate rate-limited budget). Not worth the complexity for v1.
 */
import { buffer, type Trade } from "./poll.js";
import { avgEntryUsd } from "./trade.js";

export type LocalSignal = {
  id: string; // synthetic — uses tokenAddress + firstBuyMs
  tokenAddress: string;
  tokenSymbol: string | null;
  kind: "buy" | "elite";
  score: number;
  detectedAtMs: number;
  buyerCount: number;
  combinedVolumeUsd: number;
  buyers: string[];
  topBuyerRank: number; // lowest rank number = most elite wallet involved
  priceAtSignal: number | null;
  // Volume-weighted price the smart wallets paid, and when the first of them
  // bought. Used to avoid chasing and to follow them out (trade.ts).
  avgEntryUsd?: number | null;
  firstBuyMs?: number;
};

// Track which signals we've already emitted so we don't re-fire on every tick
const emittedSignals = new Set<string>(); // tokenAddress
const SIGNAL_DEDUP_MS = 6 * 60 * 60 * 1000; // 6 hours
const seenTimestamps = new Map<string, number>(); // tokenAddress → last emit time
const CLUSTER_WINDOW_MS = 60 * 60 * 1000; // 60 min
const ELITE_RANK_MAX = 15;
const MIN_CLUSTER_BUYERS = 2;

// How much each buyer's opinion counts, from their track record (walletstats.ts).
// 1.0 = no history. Set by index.ts when wallet learning is on.
let walletWeight: (wallet: string) => number = () => 1;
// Older buys count less: a buy this many minutes old counts half as much as a
// fresh one. Infinity turns the decay off (the old behaviour).
let halfLifeMin = 30;

export function configureScoring(opts: { walletWeight?: (wallet: string) => number; halfLifeMin?: number }): void {
  if (opts.walletWeight) walletWeight = opts.walletWeight;
  if (opts.halfLifeMin !== undefined) halfLifeMin = opts.halfLifeMin;
}

/** 1.0 for a buy made just now, 0.5 at one half-life, 0.25 at two, … */
export function recencyWeight(ageMs: number): number {
  if (!Number.isFinite(halfLifeMin) || halfLifeMin <= 0) return 1;
  const ageMin = Math.max(0, ageMs) / 60000;
  return Math.pow(0.5, ageMin / halfLifeMin);
}

function clampWeight(w: number): number {
  return Number.isFinite(w) ? Math.max(0.5, Math.min(1.5, w)) : 1;
}

function pruneDedup() {
  const now = Date.now();
  for (const [addr, ts] of seenTimestamps) {
    if (now - ts > SIGNAL_DEDUP_MS) {
      seenTimestamps.delete(addr);
      emittedSignals.delete(addr);
    }
  }
}

export function detectSignals(): LocalSignal[] {
  pruneDedup();
  const now = Date.now();
  const windowStart = now - CLUSTER_WINDOW_MS;

  // Group recent BUYS by token
  const buysByToken = new Map<string, Trade[]>();
  for (const t of buffer.recent(windowStart)) {
    if (t.side !== "buy") continue;
    const arr = buysByToken.get(t.tokenAddress) || [];
    arr.push(t);
    buysByToken.set(t.tokenAddress, arr);
  }

  const out: LocalSignal[] = [];

  for (const [tokenAddr, trades] of buysByToken) {
    if (emittedSignals.has(tokenAddr)) continue;

    const uniqueBuyers = new Set(trades.map((t) => t.wallet));
    // One rank per buyer: a wallet buying three times is still one opinion
    const rankByBuyer = new Map<string, number>();
    for (const t of trades) {
      const r = t.walletRank ?? 9999;
      rankByBuyer.set(t.wallet, Math.min(r, rankByBuyer.get(t.wallet) ?? Infinity));
    }
    const buyers = [...rankByBuyer].map(([wallet, rank]) => ({ rank, weight: clampWeight(walletWeight(wallet)) }));
    const minRank = Math.min(...buyers.map((b) => b.rank));
    const combinedVol = trades.reduce((s, t) => s + (t.volumeUsd || 0), 0);
    const firstBuyMs = Math.min(...trades.map((t) => t.blockTimeMs));
    const symbol = trades.find((t) => t.tokenSymbol)?.tokenSymbol ?? null;
    const priceAtSignal = trades.find((t) => t.priceUsd && t.priceUsd > 0)?.priceUsd ?? null;

    // Path 1: cluster signal (≥2 distinct buyers in 60min)
    if (uniqueBuyers.size >= MIN_CLUSTER_BUYERS) {
      const score = scoreCluster(buyers, combinedVol, recencyWeight(now - firstBuyMs));
      out.push({
        id: `${tokenAddr}:${firstBuyMs}`,
        tokenAddress: tokenAddr,
        tokenSymbol: symbol,
        kind: "buy",
        score,
        detectedAtMs: now,
        buyerCount: uniqueBuyers.size,
        combinedVolumeUsd: combinedVol,
        buyers: [...uniqueBuyers],
        topBuyerRank: minRank,
        priceAtSignal,
        avgEntryUsd: avgEntryUsd(trades),
        firstBuyMs
      });
      emittedSignals.add(tokenAddr);
      seenTimestamps.set(tokenAddr, now);
      continue;
    }

    // Path 2: elite-single (single top-15 wallet buying alone counts)
    if (uniqueBuyers.size === 1 && minRank <= ELITE_RANK_MAX) {
      const score = scoreElite(minRank, combinedVol, buyers[0]!.weight, recencyWeight(now - firstBuyMs));
      out.push({
        id: `${tokenAddr}:${firstBuyMs}`,
        tokenAddress: tokenAddr,
        tokenSymbol: symbol,
        kind: "elite",
        score,
        detectedAtMs: now,
        buyerCount: 1,
        combinedVolumeUsd: combinedVol,
        buyers: [...uniqueBuyers],
        topBuyerRank: minRank,
        priceAtSignal,
        avgEntryUsd: avgEntryUsd(trades),
        firstBuyMs
      });
      emittedSignals.add(tokenAddr);
      seenTimestamps.set(tokenAddr, now);
    }
  }

  return out;
}

// Scoring starts from the site's formula (lib/signals.ts scoreSignal):
//   buyer_weight   = Σ 1/sqrt(rank)        — rewards elite buyers
//   volume_weight  = log10(1+vol)/5        — log-scaled USD volume
//   recency_weight = 0.5^(age/half-life)   — age of the cluster's first buy
//                                            (was always 1.0 before)
//   score = (25·buyer + 25·volume + 50·recency) × track record, clamped 0-100
// "Track record" is the buyers' average weight from walletstats.ts (0.5-1.5,
// 1.0 with no history), so a cluster of wallets whose buys usually lose gets
// scored down and one of proven winners gets scored up.
export function scoreCluster(buyers: Array<{ rank: number; weight: number }>, volumeUsd: number, recency: number): number {
  const buyerWeight = buyers.reduce((s, b) => s + 1 / Math.sqrt(Math.max(1, b.rank)), 0);
  const volumeWeight = Math.log10(1 + volumeUsd) / 5;
  const track = buyers.length ? buyers.reduce((s, b) => s + b.weight, 0) / buyers.length : 1;
  const raw = (25 * buyerWeight + 25 * volumeWeight + 50 * recency) * track;
  return Math.max(0, Math.min(100, raw));
}

export function scoreElite(rank: number, volumeUsd: number, weight = 1, recency = 1): number {
  // Solo top-15 wallets: baseline 60, +rank bonus (rank 1 = +10), +vol bonus.
  // Then scaled by the wallet's track record and how fresh the buy is (a buy
  // one half-life old keeps 75% of its score). No longer floored at 60, so a
  // top-ranked wallet with a losing record can fall under MIN_SCORE.
  const rankBonus = (16 - Math.min(15, rank)) * 0.7; // rank 1 = 10.5, rank 15 = 0.7
  const volBonus = Math.log10(1 + volumeUsd) * 2; // small linear boost
  const base = Math.min(95, 60 + rankBonus + volBonus);
  return Math.max(0, Math.min(100, base * weight * (0.5 + 0.5 * recency)));
}

export function detectionStats() {
  return {
    tokensTracked: emittedSignals.size,
    dedupedSize: seenTimestamps.size
  };
}
