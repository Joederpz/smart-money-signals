/**
 * Offline replay: run the bot's entry and exit rules over what it recorded
 * (DATA_DIR/record/*.jsonl, see recorder.ts) with many settings at once, and
 * rank them by profit. No network, no wallet, nothing is bought or sold.
 *
 *   npm run replay -- data/record
 *   npm run replay -- data/record --sl 15,20,30 --trail 15,25 --ladder "off;50:25,100:25"
 *   npm run replay -- data/record --walk-forward --tp 30,50,80   (tune on earlier days, test on the next)
 *
 * Every setting takes a comma list; the replay tries every combination.
 * --ladder alternatives are separated by ";" because a ladder has commas.
 * Settings left out use the same .env values the bot uses.
 */
import "dotenv/config";
import { promises as fs } from "fs";
import path from "path";
import { pathToFileURL } from "url";
import { nextAction, type ExitParams } from "./exits.js";
import { parseLadder, runUpPct, soldFraction, stakeCeiling, stakeFor, volSizedStake, type Rung } from "./trade.js";
import { sellSharePct, volStops, type TxnCounts } from "./volatility.js";
import type { Trade } from "./poll.js";

// ─── records ─────────────────────────────────────────────────────────────────

export type RecSignal = {
  t: number;
  tk: string;
  sym?: string;
  kind: string;
  score: number;
  buyers?: string[];
  entry?: number;
  first?: number;
  vol?: number;
  /** [buys, sells] over 5 minutes and 1 hour at the signal. */
  tx5?: [number, number];
  tx1?: [number, number];
  /** The wallet that launched the token, when found. */
  cr?: string;
  safe?: boolean;
};

const txnsOf = (sig: RecSignal): TxnCounts | null => {
  const w = (x?: [number, number]) => (Array.isArray(x) && x.length === 2 ? { buys: Number(x[0]), sells: Number(x[1]) } : undefined);
  const t = { m5: w(sig.tx5), h1: w(sig.tx1) };
  return t.m5 || t.h1 ? t : null;
};

export type Records = {
  signals: RecSignal[];
  prices: Map<string, Array<{ t: number; p: number }>>;
  trades: Map<string, Trade[]>;
};

/** Parse record lines; unreadable lines are skipped. */
export function loadRecords(texts: string[]): Records {
  const signals: RecSignal[] = [];
  const prices = new Map<string, Array<{ t: number; p: number }>>();
  const trades = new Map<string, Trade[]>();
  for (const text of texts) {
    for (const line of text.split("\n")) {
      if (!line) continue;
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof ev?.t !== "number" || typeof ev?.tk !== "string") continue;
      if (ev.e === "signal" && typeof ev.score === "number") {
        signals.push(ev as RecSignal);
      } else if (ev.e === "price" && ev.p > 0) {
        const arr = prices.get(ev.tk) ?? [];
        arr.push({ t: ev.t, p: ev.p });
        prices.set(ev.tk, arr);
      } else if (ev.e === "trade" && (ev.s === "buy" || ev.s === "sell") && typeof ev.w === "string") {
        const arr = trades.get(ev.tk) ?? [];
        arr.push({ wallet: ev.w, tokenAddress: ev.tk, tokenSymbol: null, side: ev.s, priceUsd: ev.p ?? null, volumeUsd: ev.v ?? 0, blockTimeMs: ev.t, txHash: "" });
        trades.set(ev.tk, arr);
      }
    }
  }
  signals.sort((a, b) => a.t - b.t);
  for (const arr of prices.values()) arr.sort((a, b) => a.t - b.t);
  for (const arr of trades.values()) arr.sort((a, b) => a.blockTimeMs - b.blockTimeMs);
  // The same signal recorded twice (restart) counts once
  const seen = new Set<string>();
  const unique = signals.filter((s) => {
    const k = `${s.tk}:${s.first ?? s.t}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { signals: unique, prices, trades };
}

// ─── simulation ──────────────────────────────────────────────────────────────

export type ReplaySettings = ExitParams & {
  strategy: "fixed" | "hybrid";
  minScore: number;
  kinds: string[] | null;
  maxChasePct: number;
  includeUnsafe: boolean;
  stake: { stakeUsd: number; minScore: number; scaling: boolean; minMult: number; maxMult: number };
  volStops: { on: boolean; slMult: number; slMin: number; slMax: number; trailMult: number; trailMin: number; trailMax: number };
  /** Volatility sizing: scale each stake by slPct over the token's vol stop. */
  volSizing: { on: boolean; minMult: number };
  /** Creator checks: most open per creator, and losing tokens before a creator is skipped (0 = off). */
  creator: { maxPer: number; banLosses: number };
  /** Order-flow filter: skip when sellers' share of recent trades is above maxSellShare. */
  flow: { on: boolean; maxSellShare: number; minTxns: number };
  /** Cost of each swap in percent of its value (fees, slippage, price impact). */
  costPct: number;
  /** How long after a signal the first price may come and still count as the entry. */
  entryWindowMin: number;
};

export type TradeResult = {
  token: string;
  symbol: string;
  stakeUsd: number;
  realizedUsd: number;
  reason: string;
  open: boolean;
  creator?: string;
  /** When the position opened and closed (Infinity while still open). */
  entryAt: number;
  exitAt: number;
};

export type ReplayResult = {
  trades: TradeResult[];
  skipped: Record<string, number>;
};

export function replay(rec: Records, s: ReplaySettings): ReplayResult {
  const trades: TradeResult[] = [];
  const skipped: Record<string, number> = {};
  const skip = (why: string) => (skipped[why] = (skipped[why] ?? 0) + 1);
  const c = s.costPct / 100;

  for (const sig of rec.signals) {
    if (s.kinds && !s.kinds.includes(sig.kind)) {
      skip("kind");
      continue;
    }
    if (sig.score < s.minScore) {
      skip("score");
      continue;
    }
    if (sig.safe === false && !s.includeUnsafe) {
      skip("unsafe");
      continue;
    }
    const series = rec.prices.get(sig.tk) ?? [];
    const startIdx = series.findIndex((x) => x.t >= sig.t);
    if (startIdx < 0 || series[startIdx].t - sig.t > s.entryWindowMin * 60_000) {
      skip("no_price");
      continue;
    }
    const entry = series[startIdx];
    const tokenTrades = rec.trades.get(sig.tk) ?? [];
    const buyers = sig.buyers ?? [];
    const since = sig.first ?? sig.t;
    const soldBy = (t: number) => (buyers.length ? soldFraction(tokenTrades.filter((x) => x.blockTimeMs <= t), buyers, sig.tk, since) : null);

    if (s.followSmartExits && buyers.length) {
      const sold = soldBy(entry.t);
      if (sold && sold.fraction >= s.smartExitFraction) {
        skip("smart_sold");
        continue;
      }
    }
    if (s.flow.on) {
      const f = sellSharePct(txnsOf(sig), s.flow.minTxns);
      if (f && f.pct > s.flow.maxSellShare) {
        skip("flow");
        continue;
      }
    }
    if (sig.cr && (s.creator.maxPer > 0 || s.creator.banLosses > 0)) {
      const mine = trades.filter((x) => x.creator === sig.cr);
      const done = mine.filter((x) => x.exitAt <= entry.t);
      const losses = done.filter((x) => x.realizedUsd < 0).length;
      const wins = done.filter((x) => x.realizedUsd > 0).length;
      if (s.creator.banLosses > 0 && losses >= s.creator.banLosses && losses > wins) {
        skip("creator");
        continue;
      }
      if (s.creator.maxPer > 0 && mine.filter((x) => x.entryAt <= entry.t && entry.t < x.exitAt).length >= s.creator.maxPer) {
        skip("creator_cap");
        continue;
      }
    }
    if (s.maxChasePct > 0 && sig.entry) {
      const up = runUpPct(entry.p, sig.entry);
      if (up != null && up > s.maxChasePct) {
        skip("chase");
        continue;
      }
    }

    const baseStake = stakeFor(sig.score, s.stake);
    const tokenStops = sig.vol != null ? volStops(sig.vol, s.volStops) : null;
    const vs = s.volStops.on ? tokenStops : null;
    const stake =
      s.volSizing.on && tokenStops
        ? volSizedStake(baseStake, s.slPct, tokenStops.slPct, s.volSizing.minMult, stakeCeiling(s.stake))
        : baseStake;
    const entryCost = entry.p * (1 + c);
    const legUsd = (share: number, p: number) => stake * share * ((p * (1 - c)) / entryCost - 1);

    let peak = 0;
    let rungsDone = 0;
    let soldShare = 0;
    let realized = 0;
    let closed: { reason: string; at: number } | null = null;
    let last = entry;
    for (let i = startIdx + 1; i < series.length; i++) {
      const x = series[i];
      last = x;
      const pnl = ((x.p - entry.p) / entry.p) * 100;
      if (pnl > peak) peak = pnl;
      const sold = s.followSmartExits ? soldBy(x.t) : null;
      const a = nextAction(
        {
          strategy: s.strategy,
          pnlPct: pnl,
          peakPct: peak,
          ageMin: (x.t - entry.t) / 60_000,
          rungsDone,
          smartSold: sold ? sold.fraction : null,
          slPct: vs?.slPct,
          trailPct: vs?.trailPct
        },
        s
      );
      if (a.kind === "partial") {
        realized += legUsd(a.fraction, x.p);
        soldShare += a.fraction;
        rungsDone += a.count;
      } else if (a.kind === "close") {
        realized += legUsd(1 - soldShare, x.p);
        closed = { reason: a.reason, at: x.t };
        break;
      }
    }
    if (!closed) realized += legUsd(1 - soldShare, last.p); // valued at the last price seen
    trades.push({
      token: sig.tk,
      symbol: sig.sym ?? sig.tk.slice(0, 6),
      stakeUsd: stake,
      realizedUsd: realized,
      reason: closed?.reason ?? "open",
      open: !closed,
      creator: sig.cr,
      entryAt: entry.t,
      exitAt: closed ? closed.at : Infinity
    });
  }
  return { trades, skipped };
}

export function summarize(r: ReplayResult) {
  const n = r.trades.length;
  const total = r.trades.reduce((a, t) => a + t.realizedUsd, 0);
  const staked = r.trades.reduce((a, t) => a + t.stakeUsd, 0);
  const wins = r.trades.filter((t) => t.realizedUsd > 0).length;
  // Largest peak-to-trough drop of the running total, trade by trade
  let run = 0;
  let top = 0;
  let maxDd = 0;
  for (const t of r.trades) {
    run += t.realizedUsd;
    top = Math.max(top, run);
    maxDd = Math.max(maxDd, top - run);
  }
  return {
    trades: n,
    wins,
    winRate: n ? wins / n : 0,
    totalUsd: total,
    returnPct: staked ? (total / staked) * 100 : 0,
    worstUsd: n ? Math.min(...r.trades.map((t) => t.realizedUsd)) : 0,
    maxDrawdownUsd: maxDd,
    open: r.trades.filter((t) => t.open).length
  };
}

// ─── settings grid ───────────────────────────────────────────────────────────

const env = (k: string, d: string) => process.env[k] ?? d;
const num = (k: string, d: number) => Number(process.env[k] ?? d);

/** The bot's current settings, read from the same environment variables. */
export function baseSettings(): ReplaySettings {
  const stakeUsd = num("STAKE_USD", 100);
  const minScore = num("MIN_SCORE", 60);
  const strategy = env("STRATEGY", "both");
  return {
    strategy: strategy === "fixed" ? "fixed" : "hybrid",
    tpPct: num("TP_PCT", 50),
    slPct: num("SL_PCT", 20),
    trailPct: num("TRAIL_PCT", 20),
    tpTrailAfter: num("TP_TRAIL_AFTER", 100),
    maxHoldMin: num("MAX_HOLD_MIN", 240),
    followSmartExits: env("FOLLOW_SMART_EXITS", "true") !== "false",
    smartExitFraction: num("SMART_EXIT_FRACTION", 0.5),
    breakevenAfterPartial: env("BREAKEVEN_AFTER_PARTIAL", "true") !== "false",
    ladder: parseLadder(env("TAKE_PROFIT_LADDER", "50:25,100:25")),
    minScore,
    kinds: env("COPY_KINDS", "buy,elite,stealth,graduation").split(",").map((x) => x.trim()).filter(Boolean),
    maxChasePct: num("MAX_CHASE_PCT", 40),
    includeUnsafe: false,
    stake: {
      stakeUsd,
      minScore,
      scaling: env("STAKE_SCALING", "true") !== "false",
      minMult: num("STAKE_MIN_MULT", 0.5),
      maxMult: num("STAKE_MAX_MULT", 1.5)
    },
    volStops: {
      on: env("VOL_STOPS", "false") === "true",
      slMult: num("VOL_SL_MULT", 0.5),
      slMin: num("SL_MIN_PCT", 10),
      slMax: num("SL_MAX_PCT", 40),
      trailMult: num("VOL_TRAIL_MULT", 0.5),
      trailMin: num("TRAIL_MIN_PCT", 10),
      trailMax: num("TRAIL_MAX_PCT", 40)
    },
    creator: {
      maxPer: env("CREATOR_CHECKS", "true") === "false" ? 0 : num("MAX_PER_CREATOR", 1),
      banLosses: env("CREATOR_CHECKS", "true") === "false" ? 0 : num("CREATOR_BAN_LOSSES", 2)
    },
    volSizing: {
      on: env("VOL_SIZING", "false") === "true",
      minMult: num("VOL_SIZE_MIN_MULT", 0.25)
    },
    flow: {
      on: env("FLOW_FILTER", "false") === "true",
      maxSellShare: num("MAX_SELL_SHARE", 60),
      minTxns: num("FLOW_MIN_TXNS", 20)
    },
    costPct: 1,
    entryWindowMin: 5
  };
}

type Axis = { flag: string; label: string; parse: (v: string) => unknown; apply: (s: ReplaySettings, v: any) => void; show: (s: ReplaySettings) => string };

const numParse = (v: string) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`"${v}" is not a number`);
  return n;
};
const boolParse = (v: string) => {
  if (["true", "on", "yes"].includes(v)) return true;
  if (["false", "off", "no"].includes(v)) return false;
  throw new Error(`"${v}" should be on or off`);
};

export const AXES: Axis[] = [
  { flag: "strategy", label: "strat", parse: (v) => { if (v !== "fixed" && v !== "hybrid") throw new Error(`"${v}" should be fixed or hybrid`); return v; }, apply: (s, v) => (s.strategy = v), show: (s) => s.strategy },
  { flag: "min-score", label: "minScore", parse: numParse, apply: (s, v) => { s.minScore = v; s.stake.minScore = v; }, show: (s) => `${s.minScore}` },
  { flag: "tp", label: "TP", parse: numParse, apply: (s, v) => (s.tpPct = v), show: (s) => (s.strategy === "fixed" ? `+${s.tpPct}` : "-") },
  { flag: "sl", label: "SL", parse: numParse, apply: (s, v) => (s.slPct = v), show: (s) => (s.volStops.on ? "vol" : `-${s.slPct}`) },
  { flag: "trail", label: "trail", parse: numParse, apply: (s, v) => (s.trailPct = v), show: (s) => (s.strategy === "fixed" ? "-" : s.volStops.on ? "vol" : `${s.trailPct}`) },
  { flag: "trail-after", label: "trailAfter", parse: numParse, apply: (s, v) => (s.tpTrailAfter = v), show: (s) => (s.strategy === "fixed" ? "-" : `+${s.tpTrailAfter}`) },
  { flag: "max-hold", label: "hold", parse: numParse, apply: (s, v) => (s.maxHoldMin = v), show: (s) => `${s.maxHoldMin}m` },
  { flag: "ladder", label: "ladder", parse: (v) => parseLadder(v), apply: (s, v: Rung[]) => (s.ladder = v), show: (s) => (s.ladder.length ? s.ladder.map((r) => `${r.gainPct}:${r.sellPct}`).join(",") : "off") },
  { flag: "breakeven", label: "BE", parse: boolParse, apply: (s, v) => (s.breakevenAfterPartial = v), show: (s) => (s.ladder.length && s.breakevenAfterPartial ? "on" : "off") },
  { flag: "chase", label: "chase", parse: numParse, apply: (s, v) => (s.maxChasePct = v), show: (s) => (s.maxChasePct > 0 ? `${s.maxChasePct}` : "off") },
  { flag: "smart-exit", label: "smartExit", parse: (v) => (v === "off" ? 0 : numParse(v)), apply: (s, v) => { s.followSmartExits = v > 0; if (v > 0) s.smartExitFraction = v; }, show: (s) => (s.followSmartExits ? `${s.smartExitFraction}` : "off") },
  { flag: "vol-stops", label: "volStops", parse: boolParse, apply: (s, v) => (s.volStops.on = v), show: (s) => (s.volStops.on ? "on" : "off") },
  { flag: "max-per-creator", label: "perCreator", parse: (v) => (v === "off" ? 0 : numParse(v)), apply: (s, v) => (s.creator.maxPer = v), show: (s) => (s.creator.maxPer > 0 ? `${s.creator.maxPer}` : "off") },
  { flag: "creator-ban", label: "creatorBan", parse: (v) => (v === "off" ? 0 : numParse(v)), apply: (s, v) => (s.creator.banLosses = v), show: (s) => (s.creator.banLosses > 0 ? `${s.creator.banLosses}` : "off") },
  { flag: "vol-sizing", label: "volSize", parse: boolParse, apply: (s, v) => (s.volSizing.on = v), show: (s) => (s.volSizing.on ? "on" : "off") },
  { flag: "max-sell", label: "maxSell", parse: (v) => (v === "off" ? 0 : numParse(v)), apply: (s, v) => { s.flow.on = v > 0; if (v > 0) s.flow.maxSellShare = v; }, show: (s) => (s.flow.on ? `${s.flow.maxSellShare}%` : "off") },
  { flag: "flow-min-txns", label: "flowMin", parse: numParse, apply: (s, v) => (s.flow.minTxns = v), show: (s) => (s.flow.on ? `${s.flow.minTxns}` : "-") }
];

/** Every combination of the given values; axes not given keep the base value. */
export function grid(base: ReplaySettings, values: Map<string, unknown[]>): ReplaySettings[] {
  let out: ReplaySettings[] = [base];
  for (const axis of AXES) {
    const vs = values.get(axis.flag);
    if (!vs?.length) continue;
    const next: ReplaySettings[] = [];
    for (const s of out) {
      for (const v of vs) {
        const copy: ReplaySettings = structuredClone(s);
        axis.apply(copy, v);
        next.push(copy);
      }
    }
    out = next;
  }
  return out;
}

// ─── walk-forward ────────────────────────────────────────────────────────────
//
// Ranking settings on the same days you judge them on flatters whatever fits
// those days by luck. Walk-forward tests the tuning itself: for each recorded
// day, pick the best combination using only the days before it, then trade
// that day with the pick. If the picks beat your current settings on days
// they hadn't seen, the tuning is finding something real.

/** UTC day of a timestamp, as YYYY-MM-DD (the recorder's file days). */
export const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The days that have signals, oldest first. */
export function signalDays(rec: Records): string[] {
  return [...new Set(rec.signals.map((s) => dayOf(s.t)))].sort();
}

/** The same records with only the signals of the given days (prices and trades are kept whole, so positions can run past midnight). */
export function onlyDays(rec: Records, days: Iterable<string>): Records {
  const keep = new Set(days);
  return { ...rec, signals: rec.signals.filter((s) => keep.has(dayOf(s.t))) };
}

type Summary = ReturnType<typeof summarize>;

export type Fold = {
  testDay: string;
  trainDays: string[];
  /** Index into the combinations of the one picked on the training days. */
  pick: number;
  train: Summary;
  test: Summary;
  current: Summary;
};

export type WalkForwardResult = {
  folds: Fold[];
  /** Out-of-sample totals over all test days. */
  picksUsd: number;
  currentUsd: number;
  /** The single combination that did best over the test days, chosen after the fact. */
  hindsight: { index: number; totalUsd: number };
};

/**
 * Walk forward over the recorded days. trainDays is how many earlier days to
 * tune on (0 = all of them); minTrades is the fewest training trades a
 * combination needs to be picked (with none qualifying, the current settings
 * are used). Ties go to the earlier combination.
 */
export function walkForward(
  rec: Records,
  combos: ReplaySettings[],
  current: ReplaySettings,
  opts: { trainDays?: number; minTrades?: number } = {}
): WalkForwardResult {
  const days = signalDays(rec);
  const trainN = opts.trainDays ?? 0;
  const minTrades = opts.minTrades ?? 1;
  const perDay = new Map<string, Summary[]>(); // day → summary per combination
  const curDay = new Map<string, Summary>();
  for (const d of days) {
    const r = onlyDays(rec, [d]);
    perDay.set(d, combos.map((s) => summarize(replay(r, s))));
    curDay.set(d, summarize(replay(r, current)));
  }
  const folds: Fold[] = [];
  const testTotals = combos.map(() => 0);
  for (let i = 1; i < days.length; i++) {
    const trainDays = days.slice(trainN > 0 ? Math.max(0, i - trainN) : 0, i);
    const trainRec = onlyDays(rec, trainDays);
    let best = -1;
    let bestSum: Summary | null = null;
    combos.forEach((s, k) => {
      const m = summarize(replay(trainRec, s));
      if (m.trades < minTrades) return;
      if (!bestSum || m.totalUsd > bestSum.totalUsd) {
        best = k;
        bestSum = m;
      }
    });
    const testDay = days[i];
    const daySums = perDay.get(testDay)!;
    daySums.forEach((m, k) => (testTotals[k] += m.totalUsd));
    const cur = curDay.get(testDay)!;
    folds.push({
      testDay,
      trainDays,
      pick: best,
      train: bestSum ?? summarize(replay(trainRec, current)),
      test: best >= 0 ? daySums[best] : cur,
      current: cur
    });
  }
  let hi = 0;
  testTotals.forEach((v, k) => {
    if (v > testTotals[hi]) hi = k;
  });
  return {
    folds,
    picksUsd: folds.reduce((a, f) => a + f.test.totalUsd, 0),
    currentUsd: folds.reduce((a, f) => a + f.current.totalUsd, 0),
    hindsight: { index: hi, totalUsd: combos.length ? testTotals[hi] : 0 }
  };
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

function parseArgs(argv: string[]) {
  const paths: string[] = [];
  const values = new Map<string, unknown[]>();
  const opts = { top: 15, costPct: 1, includeUnsafe: false, walkForward: false, trainDays: 0, minTrades: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      paths.push(a);
      continue;
    }
    const flag = a.slice(2);
    if (flag === "include-unsafe") {
      opts.includeUnsafe = true;
      continue;
    }
    if (flag === "walk-forward") {
      opts.walkForward = true;
      continue;
    }
    const v = argv[++i];
    if (v === undefined) throw new Error(`--${flag} needs a value`);
    if (flag === "top") opts.top = numParse(v);
    else if (flag === "cost") opts.costPct = numParse(v);
    else if (flag === "train-days") {
      opts.trainDays = numParse(v);
      if (!(Number.isInteger(opts.trainDays) && opts.trainDays >= 0)) throw new Error("--train-days must be a whole number, 0 (all earlier days) or more");
    } else if (flag === "min-trades") {
      opts.minTrades = numParse(v);
      if (!(Number.isInteger(opts.minTrades) && opts.minTrades >= 0)) throw new Error("--min-trades must be a whole number, 0 or more");
    }
    else {
      const axis = AXES.find((x) => x.flag === flag);
      if (!axis) throw new Error(`unknown option --${flag}`);
      const parts = flag === "ladder" ? v.split(";") : v.split(",");
      values.set(flag, parts.map((p) => axis.parse(p.trim())));
    }
  }
  return { paths, values, opts };
}

async function readRecordFiles(paths: string[]): Promise<string[]> {
  const files: string[] = [];
  for (const p of paths) {
    const st = await fs.stat(p).catch(() => null);
    if (!st) throw new Error(`no recording at ${p} (the bot writes to DATA_DIR/record while RECORD is on)`);
    if (st.isDirectory()) {
      for (const f of (await fs.readdir(p)).sort()) if (f.endsWith(".jsonl")) files.push(path.join(p, f));
    } else files.push(p);
  }
  return Promise.all(files.map((f) => fs.readFile(f, "utf8")));
}

const usd = (v: number) => `${v < 0 ? "-" : "+"}$${Math.abs(v).toFixed(2)}`;

async function main(): Promise<void> {
  const { paths, values, opts } = parseArgs(process.argv.slice(2));
  if (!paths.length) paths.push(path.join(process.env.DATA_DIR ?? "./data", "record"));
  const rec = loadRecords(await readRecordFiles(paths));
  const priced = [...rec.prices.values()].reduce((a, x) => a + x.length, 0);
  console.log(`📼 ${rec.signals.length} signals, ${priced} price samples, ${[...rec.trades.values()].reduce((a, x) => a + x.length, 0)} wallet trades from ${paths.join(", ")}`);
  if (!rec.signals.length) {
    console.log("Nothing to replay yet. Run the bot (sim is fine) with RECORD on for a while first.");
    return;
  }

  const base = baseSettings();
  // STRATEGY=both (the sim default) compares both exit styles
  if (!values.has("strategy") && (process.env.STRATEGY ?? "both") === "both") values.set("strategy", ["fixed", "hybrid"]);
  base.costPct = opts.costPct;
  base.includeUnsafe = opts.includeUnsafe;
  const combos = grid(base, values);
  if (combos.length > 5000) throw new Error(`${combos.length} combinations is too many; give fewer values (5000 at most)`);

  const shown = AXES.filter((a) => values.has(a.flag) || ["strategy", "sl", "trail", "ladder"].includes(a.flag));
  if (opts.walkForward) return printWalkForward(rec, combos, base, shown, opts);
  const rows = combos.map((s) => {
    const r = replay(rec, s);
    return { s, r, m: summarize(r) };
  });
  const baseRow = { s: base, m: summarize(replay(rec, base)) };
  rows.sort((a, b) => b.m.totalUsd - a.m.totalUsd);

  const head = [...shown.map((a) => a.label), "trades", "win%", "P&L", "return", "worst", "maxDD", "open"];
  const line = (s: ReplaySettings, m: ReturnType<typeof summarize>) => [
    ...shown.map((a) => a.show(s)),
    `${m.trades}`,
    `${Math.round(m.winRate * 100)}%`,
    usd(m.totalUsd),
    `${m.returnPct >= 0 ? "+" : ""}${m.returnPct.toFixed(1)}%`,
    usd(m.worstUsd),
    `$${m.maxDrawdownUsd.toFixed(0)}`,
    `${m.open}`
  ];
  const table = [head, ...rows.slice(0, opts.top).map((x) => line(x.s, x.m))];
  const widths = head.map((_, i) => Math.max(...table.map((r) => r[i].length)));
  const fmt = (r: string[]) => r.map((c, i) => c.padEnd(widths[i])).join("  ");
  console.log(`\nTop ${Math.min(opts.top, rows.length)} of ${rows.length} setting combinations by P&L (each swap costs ${opts.costPct}%):\n`);
  console.log(fmt(table[0]));
  for (const r of table.slice(1)) console.log(fmt(r));
  console.log(`\nYour current settings:\n${fmt(line(baseRow.s, baseRow.m))}`);
  const sk = replay(rec, base).skipped;
  if (Object.keys(sk).length) console.log(`(skipped with current settings: ${Object.entries(sk).map(([k, v]) => `${k} ${v}`).join(", ")})`);
  console.log(
    "\nApart from the creator checks, this replays each signal on its own: it doesn't apply MAX_OPEN_POSITIONS or the daily loss limit, and prices are only as fine as the recording (RECORD_SAMPLE_SEC). Few signals means the ranking is mostly luck."
  );
}

function printWalkForward(
  rec: Records,
  combos: ReplaySettings[],
  base: ReplaySettings,
  shown: Axis[],
  opts: { trainDays: number; minTrades: number; costPct: number }
): void {
  const days = signalDays(rec);
  if (days.length < 2) {
    console.log(`Walk-forward needs signals on at least 2 different days (UTC); this recording has ${days.length}. Let the bot record for a few more days.`);
    return;
  }
  if (combos.length < 2) console.log("Only one combination to pick from: give some settings several values (for example --sl 15,20,30) so the tuning has a choice.");
  const wf = walkForward(rec, combos, base, { trainDays: opts.trainDays, minTrades: opts.minTrades });
  const label = (s: ReplaySettings) => shown.map((a) => a.show(s)).join(" ");
  const head = ["test day", `picked (${shown.map((a) => a.label).join(" ")})`, "train P&L", "test P&L", "current"];
  const rows = wf.folds.map((f) => [
    f.testDay,
    f.pick >= 0 ? label(combos[f.pick]) : "(current, nothing qualified)",
    usd(f.train.totalUsd),
    `${usd(f.test.totalUsd)} (${f.test.trades})`,
    `${usd(f.current.totalUsd)} (${f.current.trades})`
  ]);
  const table = [head, ...rows];
  const widths = head.map((_, i) => Math.max(...table.map((r) => r[i].length)));
  const fmt = (r: string[]) => r.map((c, i) => c.padEnd(widths[i])).join("  ");
  const window = opts.trainDays > 0 ? `the ${opts.trainDays} day${opts.trainDays === 1 ? "" : "s"} before` : "all earlier days";
  console.log(`\nWalk-forward over ${days.length} days, ${combos.length} combinations: each day is traded with the best pick from ${window} (each swap costs ${opts.costPct}%).\n`);
  console.log(fmt(head));
  for (const r of rows) console.log(fmt(r));
  const picks = wf.folds.map((f) => f.pick);
  const counts = new Map<number, number>();
  for (const k of picks) counts.set(k, (counts.get(k) ?? 0) + 1);
  const [topPick, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  const n = wf.folds.length;
  console.log(`\nOn the ${n} day${n === 1 ? "" : "s"} the tuning hadn't seen: picks ${usd(wf.picksUsd)}, your current settings ${usd(wf.currentUsd)}.`);
  console.log(`Best single combination in hindsight on those days: ${usd(wf.hindsight.totalUsd)} (${label(combos[wf.hindsight.index])}). Expect the picks to trail it; that gap is what overfitting costs.`);
  if (topPick >= 0 && n > 1) console.log(`Most picked: ${label(combos[topPick])}, on ${topCount} of ${n} days.`);
  const diff = wf.picksUsd - wf.currentUsd;
  console.log(
    diff > 0
      ? `\nTuning beat your current settings on unseen days by ${usd(diff).slice(1)}. If one combination keeps getting picked, try it in sim before live.`
      : `\nTuning didn't beat your current settings on unseen days, so the top rows of a plain replay are probably luck. Keep your settings for now.`
  );
  if (n < 5) console.log(`With only ${n} test day${n === 1 ? "" : "s"}, treat this as a first look, not an answer.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`replay: ${e?.message ?? e}`);
    process.exit(1);
  });
}
