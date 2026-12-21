/**
 * Exit rules as pure functions, shared by the live loop (index.ts) and the
 * offline replay (replay.ts), so a replay makes exactly the decisions the bot
 * would have made on the same prices.
 */
import { ladderDue, type Rung } from "./trade.js";

export type ExitReason = "tp" | "sl" | "trail" | "timeout" | "smart_exit" | "breakeven";
export type ExitDecision = { exit: boolean; reason?: ExitReason };

export type ExitParams = {
  tpPct: number;
  slPct: number;
  trailPct: number;
  tpTrailAfter: number;
  maxHoldMin: number;
  followSmartExits: boolean;
  smartExitFraction: number;
  breakevenAfterPartial: boolean;
  ladder: Rung[];
};

export function decideFixed(pnlPct: number, ageMin: number, p: ExitParams, slPct = p.slPct): ExitDecision {
  if (pnlPct >= p.tpPct) return { exit: true, reason: "tp" };
  if (pnlPct <= -slPct) return { exit: true, reason: "sl" };
  if (ageMin >= p.maxHoldMin) return { exit: true, reason: "timeout" };
  return { exit: false };
}

export function decideHybrid(
  pnlPct: number,
  peakSeen: number,
  ageMin: number,
  p: ExitParams,
  slPct = p.slPct,
  trailPct = p.trailPct
): ExitDecision {
  // Phase 1 (peak < trail-activation threshold): standard SL
  if (peakSeen < p.tpTrailAfter) {
    if (pnlPct <= -slPct) return { exit: true, reason: "sl" };
    if (ageMin >= p.maxHoldMin) return { exit: true, reason: "timeout" };
    return { exit: false };
  }
  // Phase 2 (we hit +TP_TRAIL_AFTER once): trail TRAIL_PCT from highest peak,
  // but never exit below TP_TRAIL_AFTER (lock in that floor)
  const trailFloor = (peakSeen + 100) * (1 - trailPct / 100) - 100;
  const exitFloor = Math.max(trailFloor, p.tpTrailAfter);
  if (pnlPct <= exitFloor) return { exit: true, reason: "trail" };
  if (ageMin >= p.maxHoldMin) return { exit: true, reason: "timeout" };
  return { exit: false };
}

export type ExitAction =
  | { kind: "close"; reason: ExitReason }
  | { kind: "partial"; count: number; fraction: number }
  | { kind: "hold" };

export type ExitState = {
  strategy: "fixed" | "hybrid";
  pnlPct: number;
  /** Highest pnl_pct seen so far, including this one. */
  peakPct: number;
  ageMin: number;
  rungsDone: number;
  /** Share of the triggering wallets that have sold (0..1), or null when not tracked. */
  smartSold: number | null;
  /** Per-position stops (volatility-scaled), when set. */
  slPct?: number;
  trailPct?: number;
};

/** What to do with a position on this price check, in the bot's order of priority. */
export function nextAction(s: ExitState, p: ExitParams): ExitAction {
  const d =
    s.strategy === "fixed"
      ? decideFixed(s.pnlPct, s.ageMin, p, s.slPct ?? p.slPct)
      : decideHybrid(s.pnlPct, s.peakPct, s.ageMin, p, s.slPct ?? p.slPct, s.trailPct ?? p.trailPct);
  if (d.exit) return { kind: "close", reason: d.reason! };
  // Follow the smart wallets out once enough of them have sold
  if (p.followSmartExits && s.smartSold != null && s.smartSold >= p.smartExitFraction) return { kind: "close", reason: "smart_exit" };
  // After a partial sell, don't let the rest turn into a loss
  if (p.breakevenAfterPartial && s.rungsDone > 0 && s.pnlPct <= 0) return { kind: "close", reason: "breakeven" };
  if (p.ladder.length) {
    const due = ladderDue(p.ladder, s.rungsDone, s.pnlPct);
    if (due.count > 0) return { kind: "partial", count: due.count, fraction: due.fraction };
  }
  return { kind: "hold" };
}
