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

/**
 * Volatility sizing: scale a stake so a token that swings twice as much gets
 * half the money, and every trade risks about the same in dollars. The stake
 * is multiplied by refStopPct / tokenStopPct (the normal stop-loss over the
 * stop this token's swings call for), then kept between floorMult × the stake
 * and capUsd, so it never goes above the ceiling the stake settings already set.
 */
export function volSizedStake(stake: number, refStopPct: number, tokenStopPct: number, floorMult: number, capUsd: number): number {
  if (!(stake > 0) || !(refStopPct > 0) || !(tokenStopPct > 0)) return stake;
  const sized = stake * (refStopPct / tokenStopPct);
  const lo = Math.min(stake * floorMult, capUsd);
  return Math.round(Math.min(capUsd, Math.max(lo, sized)) * 100) / 100;
}

/** The most a single stake may be under the stake settings. */
export function stakeCeiling(opts: { stakeUsd: number; scaling: boolean; maxMult: number }): number {
  return Math.round(opts.stakeUsd * (opts.scaling ? Math.max(1, opts.maxMult) : 1) * 100) / 100;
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

  /**
   * Rebuild from the audit log (trades.jsonl lines). A partial sell counts on
   * the day it happened; a close counts only its last leg (final_leg_usd),
   * because its realized_usd also includes the partial sells before it.
   */
  loadFromAudit(text: string): void {
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        const ev = JSON.parse(line);
        if ((ev.event !== "close" && ev.event !== "partial") || typeof ev.strategy !== "string") continue;
        const at = Date.parse(ev.at);
        const usd = ev.event === "close" && ev.final_leg_usd != null ? Number(ev.final_leg_usd) : Number(ev.realized_usd);
        if (Number.isFinite(at)) this.add(ev.strategy, usd, at);
      } catch {
        // skip a torn line
      }
    }
  }
}

// ─── partial profit-taking ───────────────────────────────────────────────────

/** One step of the take-profit ladder: at +gainPct, sell sellPct of the original position. */
export type Rung = { gainPct: number; sellPct: number };

/**
 * Parse a ladder like "50:25,100:25" (sell 25% of the original position at
 * +50%, another 25% at +100%). An empty string, "off" or "none" turns it off.
 * Throws with a plain message when the text can't be used.
 */
export function parseLadder(text: string): Rung[] {
  const t = text.trim().toLowerCase();
  if (!t || t === "off" || t === "none" || t === "0") return [];
  const rungs: Rung[] = [];
  for (const part of t.split(",")) {
    const m = part.trim().match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
    if (!m) throw new Error(`"${part.trim()}" should look like gain:percent, for example 50:25`);
    const gainPct = Number(m[1]);
    const sellPct = Number(m[2]);
    if (!(gainPct > 0)) throw new Error(`gain in "${part.trim()}" must be above 0`);
    if (!(sellPct > 0 && sellPct < 100)) throw new Error(`percent in "${part.trim()}" must be above 0 and below 100`);
    rungs.push({ gainPct, sellPct });
  }
  rungs.sort((a, b) => a.gainPct - b.gainPct);
  for (let i = 1; i < rungs.length; i++) {
    if (rungs[i].gainPct === rungs[i - 1].gainPct) throw new Error(`gain +${rungs[i].gainPct}% appears twice`);
  }
  const total = rungs.reduce((s, r) => s + r.sellPct, 0);
  if (total >= 100) throw new Error(`the percents add up to ${total}%; keep them under 100% so part of the position rides`);
  return rungs;
}

/**
 * Which rungs are due now. `done` is how many rungs this position already
 * sold. Returns how many more to sell and what share of the ORIGINAL position
 * that is (0..1). Several rungs fire together when the price jumps past them.
 */
export function ladderDue(rungs: Rung[], done: number, pnlPct: number): { count: number; fraction: number } {
  let count = 0;
  let pct = 0;
  for (let i = done; i < rungs.length; i++) {
    if (pnlPct < rungs[i].gainPct) break;
    count++;
    pct += rungs[i].sellPct;
  }
  return { count, fraction: pct / 100 };
}

/**
 * Raw token amount for a slice of what's held. `share` is the part of the
 * CURRENT holding to sell (0..1]. Uses integers so nothing is lost to floats.
 */
export function sliceAtomic(atomic: string, share: number): string {
  const total = BigInt(atomic);
  if (share >= 1) return total.toString();
  if (!(share > 0)) return "0";
  const ppm = BigInt(Math.round(share * 1_000_000));
  return ((total * ppm) / 1_000_000n).toString();
}
