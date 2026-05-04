/**
 * Approximate wallet PnL from a stream of trades.
 * Uses average-cost basis: each buy adjusts the avg, each sell realizes against it.
 * Returns: realized PnL USD, win rate (closed positions), trade count.
 */
import type { WalletTrade } from "./birdeye";

type Position = { qty: number; avgCost: number };

export type PnLStats = {
  realizedUsd: number;
  closedTrades: number;
  wins: number;
  winRate: number;
  totalTrades: number;
};

export function computePnL(trades: WalletTrade[]): PnLStats {
  const positions = new Map<string, Position>();
  let realized = 0;
  let closed = 0;
  let wins = 0;

  // sort oldest first
  const sorted = [...trades].sort((a, b) => a.blockUnixTime - b.blockUnixTime);

  for (const t of sorted) {
    if (t.priceUsd == null || t.amount == null) continue;
    const p = positions.get(t.tokenAddress) || { qty: 0, avgCost: 0 };
    if (t.side === "buy") {
      const newQty = p.qty + t.amount;
      if (newQty > 0) {
        p.avgCost = (p.qty * p.avgCost + t.amount * t.priceUsd) / newQty;
        p.qty = newQty;
      }
    } else {
      const sellQty = Math.min(p.qty, t.amount);
      if (sellQty > 0 && p.avgCost > 0) {
        const pnl = (t.priceUsd - p.avgCost) * sellQty;
        realized += pnl;
        closed += 1;
        if (pnl > 0) wins += 1;
        p.qty -= sellQty;
        if (p.qty <= 0) p.avgCost = 0;
      }
    }
    positions.set(t.tokenAddress, p);
  }

  return {
    realizedUsd: realized,
    closedTrades: closed,
    wins,
    winRate: closed ? wins / closed : 0,
    totalTrades: sorted.length
  };
}
