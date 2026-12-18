/**
 * Trade management: when to stay out, how much to put in, and when to follow
 * the smart wallets out. Pure helpers, wired up in index.ts.
 *
 *   - Don't chase: skip a signal when the price has already run more than
 *     MAX_CHASE_PCT above what the smart wallets paid. By then most of the
 *     move they were early to is gone, and you'd be their exit liquidity.
 *   - Follow them out: once SMART_EXIT_FRACTION of the wallets that triggered
 *     a buy have sold the token, sell too. Skip the buy outright if that many
 *     have already sold before the bot gets in.
 *   - Size by conviction: stake scales from STAKE_MIN_MULT× (a signal just at
 *     MIN_SCORE) to STAKE_MAX_MULT× (score 100) of STAKE_USD. The score
 *     already carries the wallets' track records and how fresh the buys are.
 *   - Risk caps: at most MAX_OPEN_POSITIONS open per strategy, and no new
 *     buys for the rest of the UTC day once a strategy's realized loss for the
 *     day reaches DAILY_LOSS_LIMIT_USD.
 */
import type { Trade } from "./poll.js";

export function stakeFor(
  score: number,
  opts: { stakeUsd: number; minScore: number; scaling: boolean; minMult: number; maxMult: number }
): number {
  if (!opts.scaling) return opts.stakeUsd;
  const span = 100 - opts.minScore;
  const t = span > 0 ? Math.max(0, Math.min(1, (score - opts.minScore) / span)) : 1;
  const mult = opts.minMult + (opts.maxMult - opts.minMult) * t;
  return Math.round(opts.stakeUsd * mult * 100) / 100;
}

/** Volume-weighted average price the given buys paid, or null if none had a price. */
export function avgEntryUsd(trades: Trade[]): number | null {
  let vol = 0;
  let tokens = 0;
  for (const t of trades) {
    if (t.side !== "buy" || !t.priceUsd || !(t.priceUsd > 0) || !(t.volumeUsd > 0)) continue;
    vol += t.volumeUsd;
    tokens += t.volumeUsd / t.priceUsd;
  }
  return tokens > 0 ? vol / tokens : null;
}

/** % the current price sits above (positive) or below the reference price. */
export function runUpPct(currentPrice: number | null, refPrice: number | null | undefined): number | null {
  if (!currentPrice || !refPrice || !(currentPrice > 0) || !(refPrice > 0)) return null;
  return ((currentPrice - refPrice) / refPrice) * 100;
}

/** Share of `wallets` that sold `token` at or after `sinceMs`, from the trade buffer. */
export function soldFraction(trades: Trade[], wallets: string[], token: string, sinceMs: number): { sold: number; of: number; fraction: number } {
  const want = new Set(wallets);
  const sellers = new Set<string>();
  for (const t of trades) {
    if (t.side === "sell" && t.tokenAddress === token && t.blockTimeMs >= sinceMs && want.has(t.wallet)) sellers.add(t.wallet);
  }
  const of = want.size;
  return { sold: sellers.size, of, fraction: of ? sellers.size / of : 0 };
}

export function utcDay(ms = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Realized P&L per strategy per UTC day. */
export class DailyPnl {
  private byKey = new Map<string, number>();

  add(strategy: string, usd: number, atMs = Date.now()): void {
    if (!Number.isFinite(usd)) return;
    const k = `${utcDay(atMs)}:${strategy}`;
    this.byKey.set(k, (this.byKey.get(k) ?? 0) + usd);
  }

  today(strategy: string, nowMs = Date.now()): number {
    return this.byKey.get(`${utcDay(nowMs)}:${strategy}`) ?? 0;
  }

  /** Rebuild from the audit log's close events (trades.jsonl lines). */
  loadFromAudit(text: string): void {
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        const ev = JSON.parse(line);
        if (ev.event !== "close" || typeof ev.strategy !== "string") continue;
        const at = Date.parse(ev.at);
        if (Number.isFinite(at)) this.add(ev.strategy, Number(ev.realized_usd), at);
      } catch {
        // skip a torn line
      }
    }
  }
}
