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
};

// Track which signals we've already emitted so we don't re-fire on every tick
const emittedSignals = new Set<string>(); // tokenAddress
const SIGNAL_DEDUP_MS = 6 * 60 * 60 * 1000; // 6 hours
const seenTimestamps = new Map<string, number>(); // tokenAddress → last emit time
const CLUSTER_WINDOW_MS = 60 * 60 * 1000; // 60 min
const ELITE_RANK_MAX = 15;
const MIN_CLUSTER_BUYERS = 2;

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
    const ranks = trades.map((t) => t.walletRank ?? 9999);
    const minRank = Math.min(...ranks);
    const combinedVol = trades.reduce((s, t) => s + (t.volumeUsd || 0), 0);
    const firstBuyMs = Math.min(...trades.map((t) => t.blockTimeMs));
    const symbol = trades.find((t) => t.tokenSymbol)?.tokenSymbol ?? null;
    const priceAtSignal = trades.find((t) => t.priceUsd && t.priceUsd > 0)?.priceUsd ?? null;

    // Path 1: cluster signal (≥2 distinct buyers in 60min)
    if (uniqueBuyers.size >= MIN_CLUSTER_BUYERS) {
      const score = scoreCluster(uniqueBuyers.size, ranks, combinedVol);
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
        priceAtSignal
      });
      emittedSignals.add(tokenAddr);
      seenTimestamps.set(tokenAddr, now);
      continue;
    }

    // Path 2: elite-single (single top-15 wallet buying alone counts)
    if (uniqueBuyers.size === 1 && minRank <= ELITE_RANK_MAX) {
      const score = scoreElite(minRank, combinedVol);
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
        priceAtSignal
      });
      emittedSignals.add(tokenAddr);
      seenTimestamps.set(tokenAddr, now);
    }
  }

  return out;
}

// Scoring mirrors the site's formula (lib/signals.ts scoreSignal):
//   buyer_weight = Σ 1/sqrt(rank)   — rewards elite buyers
//   volume_weight = log10(1+vol)/5  — log-scaled USD volume
//   recency_weight = always 1.0     — bot only sees fresh trades anyway
//   score = 25·buyer + 25·volume + 50·recency, clamped 0-100
function scoreCluster(buyerCount: number, ranks: number[], volumeUsd: number): number {
  const buyerWeight = ranks.reduce((s, r) => s + 1 / Math.sqrt(Math.max(1, r)), 0);
  const volumeWeight = Math.log10(1 + volumeUsd) / 5;
  const recencyWeight = 1.0;
  const raw = 25 * buyerWeight + 25 * volumeWeight + 50 * recencyWeight;
  return Math.max(0, Math.min(100, raw));
}

function scoreElite(rank: number, volumeUsd: number): number {
  // Solo top-15 wallets: baseline 60, +rank bonus (rank 1 = +10), +vol bonus
  const rankBonus = (16 - Math.min(15, rank)) * 0.7; // rank 1 = 10.5, rank 15 = 0.7
  const volBonus = Math.log10(1 + volumeUsd) * 2; // small linear boost
  return Math.max(60, Math.min(95, 60 + rankBonus + volBonus));
}

export function detectionStats() {
  return {
    tokensTracked: emittedSignals.size,
    dedupedSize: seenTimestamps.size
  };
}
