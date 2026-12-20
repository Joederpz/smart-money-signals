#!/usr/bin/env node
import "dotenv/config";
/**
 * @smartmoney/sniper-bot — copies Smart Money Signals with disciplined exits.
 *
 * Three strategies (set via STRATEGY env):
 *   fixed   — TP +50% / SL -20% (matches BacktestSimulator default)
 *   hybrid  — fixed SL until peak hits +TP_TRAIL_AFTER (default 100%),
 *             then trail 20% from highest observed price (massive upside capture)
 *   both    — SIM ONLY: track BOTH virtual positions per signal, exit each
 *             independently, log P&L per strategy at end of each closed trade.
 *             Backtest showed hybrid is ~15× better than fixed; this lets you
 *             see if that holds in live market conditions.
 *
 * Live mode picks ONE strategy (real swaps can't double-buy).
 * Sim mode default is "both" so you can compare.
 */
import { SmartMoney, type Signal, type SignalKind } from "@smartmoney/sdk";
import { promises as fs } from "fs";
import path from "path";
import { audit, initAudit, log, onAudit } from "./log.js";
import { AuditStats, createDashboard, type DashLive } from "./dashboard.js";
import { createSimExec, createLiveExec, liveCountdown, fetchSolPrice, type Exec, type PriorityLevel } from "./exec.js";
import { fetchWithTimeout } from "./http.js";
import { loadWallets, type Wallet } from "./wallets.js";
import { pollBatch, bufferStats, buffer } from "./poll.js";
import { startWalletStream, type WalletStream } from "./stream.js";
import { startRpcFeed } from "./rpcfeed.js";
import { detectSignals as detectLocal, configureScoring, type LocalSignal } from "./detect.js";
import { createWalletStats, type WalletStats } from "./walletstats.js";
import { createSafetyChecker, type SafetyChecker } from "./safety.js";
import { CreatorBook, createCreatorLookup, openFromCreator } from "./creator.js";
import { stakeFor, stakeCeiling, volSizedStake, runUpPct, soldFraction, DailyPnl, parseLadder, sliceAtomic, type Rung } from "./trade.js";
import { sampleAndDetectStealth, stealthStats } from "./stealth.js";
import { createMarketLookup, sellSharePct, volStops } from "./volatility.js";
import { nextAction, type ExitParams, type ExitReason } from "./exits.js";
import { createRecorder, type Recorder } from "./recorder.js";

// ─── config ──────────────────────────────────────────────────────────────────

const cfg = {
  // Strategy
  strategy: (process.env.STRATEGY ?? "both") as "fixed" | "hybrid" | "both",
  tpPct: Number(process.env.TP_PCT ?? 50),
  slPct: Number(process.env.SL_PCT ?? 20),
  trailPct: Number(process.env.TRAIL_PCT ?? 20),
  tpTrailAfter: Number(process.env.TP_TRAIL_AFTER ?? 100), // hybrid: switch to trailing once peak hits this
  maxHoldMin: Number(process.env.MAX_HOLD_MIN ?? 240),

  // Sizing + filter
  stakeUsd: Number(process.env.STAKE_USD ?? 100),
  minScore: Number(process.env.MIN_SCORE ?? 60),
  copyKinds: (process.env.COPY_KINDS ?? "buy,elite,stealth,graduation")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean) as SignalKind[],

  // Plumbing
  pollIntervalSec: Number(process.env.POLL_INTERVAL_SEC ?? 20),
  live: process.env.LIVE === "true",
  walletSecret: process.env.WALLET_SECRET_KEY ?? "",
  rpcUrl: process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com",
  dataDir: process.env.DATA_DIR ?? "./data",
  apiUrl: process.env.SMS_API_URL ?? "https://smart-money-sol.vercel.app",
  // Optional: your own dedicated Birdeye key for the bot's price polling.
  // When set, Birdeye is tried first; DexScreener stays as fallback. Recommended
  // for live mode — DexScreener can return stale or null prices, especially
  // on pump.fun pre-graduation tokens.
  birdeyeApiKey: process.env.BIRDEYE_API_KEY ?? "",
  // STANDALONE MODE: bot does its own wallet polling + signal detection using
  // its Birdeye key. Doesn't depend on the site's signal API. Use this when
  // the site's pipeline is dead and you don't want to share the bot's CU.
  standalone: process.env.STANDALONE_MODE === "true",
  walletTopN: Number(process.env.WALLET_TOP_N ?? 100),
  walletPollBatch: Number(process.env.WALLET_POLL_BATCH ?? 10),
  // Stealth detection (standalone-mode only — needs token_overview samples).
  // STEALTH_SAMPLE_BATCH=0 disables it; lower if hitting 429s on Birdeye.
  stealthSampleBatch: Number(process.env.STEALTH_SAMPLE_BATCH ?? 5),
  // Yellowstone gRPC (standalone mode). When GRPC_ENDPOINT is set the bot
  // streams every transaction of the tracked wallets instead of polling
  // Birdeye in batches. GRPC_X_TOKEN is the provider's access token.
  grpcEndpoint: process.env.GRPC_ENDPOINT ?? "",
  grpcXToken: process.env.GRPC_X_TOKEN ?? "",
  // Optional local wallet list (JSON array of addresses or {address, rank}),
  // used instead of the site's /api/wallets.
  walletsFile: process.env.WALLETS_FILE ?? "",
  // Where standalone mode gets the tracked wallets' trades:
  //   rpc     — free: standard Solana websocket on SOLANA_RPC_URL (no paid API)
  //   grpc    — Yellowstone gRPC on GRPC_ENDPOINT (paid add-on at most providers)
  //   birdeye — poll Birdeye in batches (uses BIRDEYE_API_KEY credits)
  //   auto    — grpc if GRPC_ENDPOINT is set, else birdeye if BIRDEYE_API_KEY is set, else rpc
  walletFeed: (process.env.WALLET_FEED ?? "auto").trim().toLowerCase() as "auto" | "rpc" | "grpc" | "birdeye",
  // Free RPC feed: websocket URL (defaults to SOLANA_RPC_URL with https→wss)
  // and how many getTransaction calls per second it may make.
  rpcWsUrl: process.env.RPC_WS_URL ?? "",
  rpcMaxRps: Number(process.env.RPC_MAX_RPS ?? 3),

  // Live execution tuning. Slippage is in basis points (100 = 1%).
  // Memecoins move fast: 1% (the old hard-coded value) made stop-loss sells
  // fail exactly when they mattered most. Sells now start at SELL_SLIPPAGE_BPS
  // and double on every failed attempt, up to SELL_SLIPPAGE_MAX_BPS.
  buySlippageBps: Number(process.env.BUY_SLIPPAGE_BPS ?? 300),
  sellSlippageBps: Number(process.env.SELL_SLIPPAGE_BPS ?? 500),
  sellSlippageMaxBps: Number(process.env.SELL_SLIPPAGE_MAX_BPS ?? 2500),
  priorityLevel: (process.env.PRIORITY_LEVEL ?? "high") as PriorityLevel,
  priorityMaxLamports: Number(process.env.PRIORITY_MAX_LAMPORTS ?? 1_000_000),
  // Jupiter API key from portal.jup.ag. Jupiter has deprecated the keyless
  // lite-api.jup.ag; with a key the bot uses api.jup.ag instead.
  jupiterApiKey: process.env.JUPITER_API_KEY ?? "",

  // Free rug checks before every buy (safety.ts). On by default.
  safetyChecks: process.env.SAFETY_CHECKS !== "false",
  minLiquidityUsd: Number(process.env.MIN_LIQUIDITY_USD ?? 5000),
  allowMintAuthority: process.env.ALLOW_MINT_AUTHORITY === "true",
  allowFreezeAuthority: process.env.ALLOW_FREEZE_AUTHORITY === "true",

  // Smarter scoring (standalone mode). WALLET_LEARNING scores each tracked
  // wallet by how often its buys were up WALLET_WIN_PCT after
  // WALLET_SCORE_HORIZON_MIN, and weights signals by it (walletstats.ts).
  walletLearning: process.env.WALLET_LEARNING !== "false",
  walletScoreHorizonMin: Number(process.env.WALLET_SCORE_HORIZON_MIN ?? 60),
  walletWinPct: Number(process.env.WALLET_WIN_PCT ?? 10),
  // A buy this many minutes old counts half as much in a signal's score.
  // 0 turns the decay off.
  scoreHalfLifeMin: Number(process.env.SCORE_HALF_LIFE_MIN ?? 30),

  // Trade management (trade.ts).
  // Skip a signal when the price is already this % above what the smart
  // wallets paid (0 = off).
  maxChasePct: Number(process.env.MAX_CHASE_PCT ?? 40),
  // Sell once this share of the wallets that triggered a buy have sold it.
  followSmartExits: process.env.FOLLOW_SMART_EXITS !== "false",
  smartExitFraction: Number(process.env.SMART_EXIT_FRACTION ?? 0.5),
  // Stake scales from STAKE_MIN_MULT x STAKE_USD at MIN_SCORE to STAKE_MAX_MULT x at 100.
  stakeScaling: process.env.STAKE_SCALING !== "false",
  stakeMinMult: Number(process.env.STAKE_MIN_MULT ?? 0.5),
  stakeMaxMult: Number(process.env.STAKE_MAX_MULT ?? 1.5),
  // Risk caps, per strategy. 0 = no cap.
  maxOpenPositions: Number(process.env.MAX_OPEN_POSITIONS ?? 10),
  dailyLossLimitUsd: Number(process.env.DAILY_LOSS_LIMIT_USD ?? 5 * Number(process.env.STAKE_USD ?? 100)),

  // Partial profit-taking. "gain:percent" steps: "50:25,100:25" sells 25% of
  // the original position at +50% and another 25% at +100%; the rest rides on
  // the strategy's own exits. "off" turns it off.
  takeProfitLadder: process.env.TAKE_PROFIT_LADDER ?? "50:25,100:25",
  // Once any part has been sold, sell the rest if the price falls back to the entry.
  breakevenAfterPartial: process.env.BREAKEVEN_AFTER_PARTIAL !== "false",

  // Volatility-scaled stops (volatility.ts). Off by default: the bot still
  // logs and audits the stops it would have used, so you can compare in sim.
  // Stop-loss = VOL_SL_MULT × the token's typical hourly move, kept within
  // SL_MIN_PCT..SL_MAX_PCT; the trailing stop the same with the TRAIL_ values.
  volStops: process.env.VOL_STOPS === "true",
  volSlMult: Number(process.env.VOL_SL_MULT ?? 0.5),
  slMinPct: Number(process.env.SL_MIN_PCT ?? 10),
  slMaxPct: Number(process.env.SL_MAX_PCT ?? 40),
  volTrailMult: Number(process.env.VOL_TRAIL_MULT ?? 0.5),
  trailMinPct: Number(process.env.TRAIL_MIN_PCT ?? 10),
  trailMaxPct: Number(process.env.TRAIL_MAX_PCT ?? 40),

  // Read-only web dashboard (dashboard.ts), for watching the bot from a phone.
  // Off by default. Needs DASHBOARD_PASSWORD (12+ characters). Listens on
  // DASHBOARD_HOST, which is 127.0.0.1 (this computer only) unless you set it
  // to 0.0.0.0 to reach it from your phone; see the README for safe ways.
  dashboard: process.env.DASHBOARD === "true",
  dashboardHost: process.env.DASHBOARD_HOST ?? "127.0.0.1",
  dashboardPort: Number(process.env.DASHBOARD_PORT ?? 8787),
  dashboardPassword: process.env.DASHBOARD_PASSWORD ?? "",

  // Creator checks (creator.ts). Find who launched each token (the payer of
  // its first transaction, from free RPC calls) and skip it when the bot
  // already holds MAX_PER_CREATOR of that creator's tokens, or has lost on
  // CREATOR_BAN_LOSSES of them and lost more often than it won. 0 turns
  // either off. A creator that can't be found never blocks a buy.
  creatorChecks: process.env.CREATOR_CHECKS !== "false",
  maxPerCreator: Number(process.env.MAX_PER_CREATOR ?? 1),
  creatorBanLosses: Number(process.env.CREATOR_BAN_LOSSES ?? 2),

  // Volatility sizing (trade.ts). Scale each stake by SL_PCT over the stop the
  // token's swings call for (the vol stop, whether VOL_STOPS is on or not), so
  // wild tokens get less money and calm ones more. Never below
  // VOL_SIZE_MIN_MULT × the stake, never above STAKE_USD × STAKE_MAX_MULT
  // (STAKE_USD when STAKE_SCALING=false). Off by default.
  volSizing: process.env.VOL_SIZING === "true",
  volSizeMinMult: Number(process.env.VOL_SIZE_MIN_MULT ?? 0.25),

  // Order-flow filter (volatility.ts). Skip a buy when sellers made more than
  // MAX_SELL_SHARE percent of the token's recent trades on DexScreener: the
  // last 5 minutes if they hold FLOW_MIN_TXNS trades, otherwise the last hour.
  // Off by default; the log and trades.jsonl show the share either way.
  flowFilter: process.env.FLOW_FILTER === "true",
  maxSellShare: Number(process.env.MAX_SELL_SHARE ?? 60),
  flowMinTxns: Number(process.env.FLOW_MIN_TXNS ?? 20),

  // Record trades, signals and prices to DATA_DIR/record/ for offline replay
  // (npm run replay). Every signal's token is price-sampled every
  // RECORD_SAMPLE_SEC for RECORD_WATCH_MIN (default MAX_HOLD_MIN), bought or not.
  record: process.env.RECORD !== "false",
  recordSampleSec: Number(process.env.RECORD_SAMPLE_SEC ?? 60),
  recordWatchMin: Number(process.env.RECORD_WATCH_MIN ?? process.env.MAX_HOLD_MIN ?? 240),
  recordMaxWatch: Number(process.env.RECORD_MAX_WATCH ?? 50)
};

let ladder: Rung[] = [];

function validateConfig(): string[] {
  const problems: string[] = [];
  const bps = (name: string, v: number) => {
    if (!Number.isInteger(v) || v < 1 || v > 5000) problems.push(`${name} must be a whole number from 1 to 5000 (got ${v})`);
  };
  bps("BUY_SLIPPAGE_BPS", cfg.buySlippageBps);
  bps("SELL_SLIPPAGE_BPS", cfg.sellSlippageBps);
  bps("SELL_SLIPPAGE_MAX_BPS", cfg.sellSlippageMaxBps);
  if (cfg.sellSlippageMaxBps < cfg.sellSlippageBps) problems.push("SELL_SLIPPAGE_MAX_BPS must be at least SELL_SLIPPAGE_BPS");
  if (!["medium", "high", "veryHigh"].includes(cfg.priorityLevel)) problems.push(`PRIORITY_LEVEL must be medium, high or veryHigh (got ${cfg.priorityLevel})`);
  if (!Number.isInteger(cfg.priorityMaxLamports) || cfg.priorityMaxLamports < 0) problems.push("PRIORITY_MAX_LAMPORTS must be a whole number ≥ 0");
  if (!(cfg.pollIntervalSec > 0)) problems.push("POLL_INTERVAL_SEC must be greater than 0");
  if (!["auto", "rpc", "grpc", "birdeye"].includes(cfg.walletFeed)) problems.push(`WALLET_FEED must be auto, rpc, grpc or birdeye (got ${cfg.walletFeed})`);
  if (cfg.walletFeed === "grpc" && !cfg.grpcEndpoint) problems.push("WALLET_FEED=grpc needs GRPC_ENDPOINT");
  if (cfg.walletFeed === "birdeye" && !cfg.birdeyeApiKey) problems.push("WALLET_FEED=birdeye needs BIRDEYE_API_KEY");
  if (!(cfg.rpcMaxRps > 0)) problems.push("RPC_MAX_RPS must be greater than 0");
  if (cfg.rpcWsUrl && !/^wss?:\/\/[^\s]+$/.test(cfg.rpcWsUrl)) problems.push("RPC_WS_URL must start with wss:// (or ws://)");
  if (cfg.grpcEndpoint && !/^https?:\/\/[^\s]+$/.test(cfg.grpcEndpoint)) problems.push("GRPC_ENDPOINT must be a full URL starting with https:// (or http://)");
  if (!(cfg.minLiquidityUsd >= 0)) problems.push("MIN_LIQUIDITY_USD must be 0 or more");
  if (!(cfg.walletScoreHorizonMin >= 5 && cfg.walletScoreHorizonMin <= 1440)) problems.push("WALLET_SCORE_HORIZON_MIN must be from 5 to 1440");
  if (!(cfg.walletWinPct >= 0 && cfg.walletWinPct <= 1000)) problems.push("WALLET_WIN_PCT must be from 0 to 1000");
  if (!(cfg.scoreHalfLifeMin >= 0)) problems.push("SCORE_HALF_LIFE_MIN must be 0 or more");
  if (!(cfg.maxChasePct >= 0)) problems.push("MAX_CHASE_PCT must be 0 or more");
  if (!(cfg.smartExitFraction > 0 && cfg.smartExitFraction <= 1)) problems.push("SMART_EXIT_FRACTION must be above 0 and at most 1");
  if (!(cfg.stakeMinMult > 0 && cfg.stakeMaxMult >= cfg.stakeMinMult && cfg.stakeMaxMult <= 5)) problems.push("STAKE_MIN_MULT must be above 0, and STAKE_MAX_MULT from STAKE_MIN_MULT up to 5");
  if (!(Number.isInteger(cfg.maxOpenPositions) && cfg.maxOpenPositions >= 0)) problems.push("MAX_OPEN_POSITIONS must be a whole number, 0 or more");
  if (!(cfg.dailyLossLimitUsd >= 0)) problems.push("DAILY_LOSS_LIMIT_USD must be 0 or more");
  if (cfg.dashboard) {
    if (cfg.dashboardPassword.length < 12) problems.push("DASHBOARD_PASSWORD must be at least 12 characters when DASHBOARD=true");
    if (!(Number.isInteger(cfg.dashboardPort) && cfg.dashboardPort >= 1 && cfg.dashboardPort <= 65535)) problems.push("DASHBOARD_PORT must be a whole number from 1 to 65535");
    if (!/^[0-9a-fA-F.:]+$|^localhost$/.test(cfg.dashboardHost)) problems.push("DASHBOARD_HOST must be an IP address such as 127.0.0.1 or 0.0.0.0");
  }
  if (!(Number.isInteger(cfg.maxPerCreator) && cfg.maxPerCreator >= 0)) problems.push("MAX_PER_CREATOR must be a whole number, 0 or more");
  if (!(Number.isInteger(cfg.creatorBanLosses) && cfg.creatorBanLosses >= 0)) problems.push("CREATOR_BAN_LOSSES must be a whole number, 0 or more");
  if (!(cfg.volSizeMinMult > 0 && cfg.volSizeMinMult <= 1)) problems.push("VOL_SIZE_MIN_MULT must be above 0 and at most 1");
  if (!(cfg.maxSellShare > 0 && cfg.maxSellShare <= 100)) problems.push("MAX_SELL_SHARE must be above 0 and at most 100");
  if (!(Number.isInteger(cfg.flowMinTxns) && cfg.flowMinTxns >= 1)) problems.push("FLOW_MIN_TXNS must be a whole number, 1 or more");
  if (!(cfg.recordSampleSec >= 5)) problems.push("RECORD_SAMPLE_SEC must be 5 or more");
  if (!(cfg.recordWatchMin > 0)) problems.push("RECORD_WATCH_MIN must be above 0");
  if (!(Number.isInteger(cfg.recordMaxWatch) && cfg.recordMaxWatch >= 1)) problems.push("RECORD_MAX_WATCH must be a whole number, 1 or more");
  if (!(cfg.volSlMult > 0 && cfg.volTrailMult > 0)) problems.push("VOL_SL_MULT and VOL_TRAIL_MULT must be above 0");
  if (!(cfg.slMinPct > 0 && cfg.slMaxPct >= cfg.slMinPct && cfg.slMaxPct < 100)) problems.push("SL_MIN_PCT must be above 0, and SL_MAX_PCT from SL_MIN_PCT up to below 100");
  if (!(cfg.trailMinPct > 0 && cfg.trailMaxPct >= cfg.trailMinPct && cfg.trailMaxPct < 100)) problems.push("TRAIL_MIN_PCT must be above 0, and TRAIL_MAX_PCT from TRAIL_MIN_PCT up to below 100");
  try {
    ladder = parseLadder(cfg.takeProfitLadder);
  } catch (e: any) {
    problems.push(`TAKE_PROFIT_LADDER: ${e?.message ?? e}`);
  }
  for (const name of ["SAFETY_CHECKS", "WALLET_LEARNING", "ALLOW_MINT_AUTHORITY", "ALLOW_FREEZE_AUTHORITY", "FOLLOW_SMART_EXITS", "STAKE_SCALING", "BREAKEVEN_AFTER_PARTIAL", "VOL_STOPS", "VOL_SIZING", "FLOW_FILTER", "CREATOR_CHECKS", "RECORD", "DASHBOARD"]) {
    const v = process.env[name];
    if (v !== undefined && v !== "" && v !== "true" && v !== "false") problems.push(`${name} must be true or false (got ${v})`);
  }
  if (cfg.live && !cfg.safetyChecks) problems.push("SAFETY_CHECKS=false is sim-only; live mode always checks tokens before buying");
  return problems;
}

const configProblems = validateConfig();
if (configProblems.length) {
  for (const p of configProblems) log.error(`config: ${p}`);
  process.exit(1);
}

if (cfg.live && cfg.strategy === "both") {
  log.error("STRATEGY=both is sim-only (real swaps can't double-buy). Set STRATEGY=fixed or hybrid for LIVE mode.");
  process.exit(1);
}

// ─── position store ──────────────────────────────────────────────────────────

type StrategyTag = "fixed" | "hybrid";

type Position = {
  // Composite key: `${signalId}:${strategy}` — allows two positions per signal in "both" mode
  key: string;
  strategy: StrategyTag;
  signalId: number;
  tokenAddress: string;
  symbol: string;
  kind: SignalKind;
  entryPrice: number;
  entryAtMs: number;
  tokens: number;
  stakeUsd: number;
  peakSeen: number; // highest pnl_pct observed (used by trailing logic)
  // Live only: exact raw token amount received and the mint's decimals.
  // Positions saved by older versions won't have these; sell() then converts
  // `tokens` using the mint's real decimals.
  atomicAmount?: string;
  decimals?: number;
  // Failed sell attempts so far. Each failure doubles the next sell's slippage.
  sellAttempts?: number;
  // Standalone signals: the wallets that triggered the buy, and when the first
  // of them bought. When enough of them sell, the bot sells too.
  followWallets?: string[];
  followSinceMs?: number;
  // Partial profit-taking: how many ladder steps have sold, what percent of the
  // original position that was, and the dollars those sells realized.
  rungsDone?: number;
  soldPct?: number;
  partialUsd?: number;
  // Volatility-scaled stops chosen at entry (VOL_STOPS=true). Without them the
  // position uses SL_PCT and TRAIL_PCT.
  slPct?: number;
  trailPct?: number;
  // The wallet that launched the token, when it could be found (creator.ts).
  creator?: string;
};

let positions: Record<string, Position> = {};
let positionsFile: string;

async function loadPositions(): Promise<void> {
  positionsFile = path.join(cfg.dataDir, "positions.json");
  try {
    const txt = await fs.readFile(positionsFile, "utf8");
    positions = JSON.parse(txt);
    log.info(`📂 loaded ${Object.keys(positions).length} open position(s) from ${positionsFile}`);
  } catch {
    positions = {};
  }
}

async function savePositions(): Promise<void> {
  await fs.writeFile(positionsFile, JSON.stringify(positions, null, 2)).catch(() => {});
}

// ─── price ───────────────────────────────────────────────────────────────────
// Birdeye is primary when BIRDEYE_API_KEY is set (more reliable for pump.fun
// pre-graduation tokens). DexScreener is fallback when Birdeye fails/null/no
// key. Both apply a liquidity floor so dead pools don't poison prices.

async function fetchPriceBirdeye(tokenAddress: string): Promise<number | null> {
  if (!cfg.birdeyeApiKey) return null;
  try {
    const r = await fetchWithTimeout(`https://public-api.birdeye.so/defi/price?address=${tokenAddress}`, {
      headers: { "x-api-key": cfg.birdeyeApiKey, "x-chain": "solana" }
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { success?: boolean; data?: { value?: number; updateUnixTime?: number } };
    if (!j.success) return null;
    const v = j.data?.value;
    if (!v || v <= 0) return null;
    // Treat anything older than 30 min as stale — fall through to DexScreener
    const ageSeconds = Date.now() / 1000 - (j.data?.updateUnixTime || 0);
    if (ageSeconds > 1800) return null;
    return v;
  } catch {
    return null;
  }
}

async function fetchPriceDexScreener(tokenAddress: string): Promise<number | null> {
  try {
    const r = await fetchWithTimeout(`https://api.dexscreener.com/latest/dex/tokens/${tokenAddress}`);
    if (!r.ok) return null;
    const j = (await r.json()) as { pairs?: Array<{ priceUsd?: string; liquidity?: { usd?: number } }> };
    const pairs = (j.pairs || []).filter((p) => (p.liquidity?.usd ?? 0) >= 100);
    pairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
    const p = parseFloat(pairs[0]?.priceUsd || "");
    return isNaN(p) ? null : p;
  } catch {
    return null;
  }
}

async function fetchPrice(tokenAddress: string): Promise<number | null> {
  const fromBirdeye = await fetchPriceBirdeye(tokenAddress);
  if (fromBirdeye != null) return fromBirdeye;
  return fetchPriceDexScreener(tokenAddress);
}

// ─── exit decision per strategy ──────────────────────────────────────────────
// The rules live in exits.ts so the offline replay uses exactly the same ones.

function exitParams(): ExitParams {
  return {
    tpPct: cfg.tpPct,
    slPct: cfg.slPct,
    trailPct: cfg.trailPct,
    tpTrailAfter: cfg.tpTrailAfter,
    maxHoldMin: cfg.maxHoldMin,
    followSmartExits: cfg.followSmartExits,
    smartExitFraction: cfg.smartExitFraction,
    breakevenAfterPartial: cfg.breakevenAfterPartial,
    ladder
  };
}

// ─── main signal-handling loop ───────────────────────────────────────────────

const sms = new SmartMoney({
  baseUrl: cfg.apiUrl,
  userAgent: "@smartmoney/sniper-bot v0.1",
  fetch: fetchWithTimeout as typeof fetch
});
let exec: Exec;
let standaloneWallets: Wallet[] = []; // populated in main() when standalone=true
let walletStream: WalletStream | null = null; // set in main() for the rpc and grpc feeds

function resolvedFeed(): "rpc" | "grpc" | "birdeye" {
  if (cfg.walletFeed !== "auto") return cfg.walletFeed;
  if (cfg.grpcEndpoint) return "grpc";
  if (cfg.birdeyeApiKey) return "birdeye";
  return "rpc";
}
const FEED_NAMES = { rpc: "free RPC feed", grpc: "gRPC stream", birdeye: "Birdeye polling" } as const;

// SOL/USD for valuing SOL-quoted trades seen on the stream. Refreshed in the
// background so the stream handler never waits on HTTP.
let solPriceUsd: number | null = null;
async function refreshSolPrice(): Promise<void> {
  const p = await fetchSolPrice();
  if (p) solPriceUsd = p;
}

function strategiesToOpen(): StrategyTag[] {
  if (cfg.strategy === "both") return ["fixed", "hybrid"];
  return [cfg.strategy];
}

// --- mode A: pull signals from site API (default) ---
async function checkForNewSignalsViaSDK(): Promise<void> {
  const since = new Date(Date.now() - 5 * 60 * 1000);
  let resp;
  try {
    resp = await sms.signals.list({ minScore: cfg.minScore, since, limit: 20 });
  } catch (e: any) {
    log.warn(`SMS API error: ${e?.message?.slice(0, 100)}`);
    return;
  }

  for (const sig of resp.data) {
    await recordSignal(`sdk:${sig.id}`, {
      token: sig.token.address,
      symbol: sig.token.symbol,
      kind: sig.kind,
      score: sig.score,
      avgEntryUsd: sig.price?.at_signal ?? null,
      firstBuyMs: Date.parse(sig.detected_at) || undefined
    });
    if (!cfg.copyKinds.includes(sig.kind)) continue;
    for (const strategy of strategiesToOpen()) {
      const key = `${sig.id}:${strategy}`;
      if (positions[key]) continue;
      await openPosition(sig, strategy);
    }
  }
}

// --- mode B: standalone — bot polls wallets + detects signals itself ---
let lastBufferReportMs = Date.now();
let streamDownWarned = false;
async function checkForNewSignalsStandalone(): Promise<void> {
  const streamOk = walletStream?.healthy() ?? false;
  if (walletStream) {
    if (!streamOk && !streamDownWarned) {
      log.warn(
        cfg.birdeyeApiKey
          ? `${FEED_NAMES[resolvedFeed()]} is down — polling Birdeye until it comes back`
          : `${FEED_NAMES[resolvedFeed()]} is down and there is no BIRDEYE_API_KEY to fall back on; waiting for it to come back`
      );
      streamDownWarned = true;
    } else if (streamOk && streamDownWarned) {
      log.info(`${FEED_NAMES[resolvedFeed()]} is back`);
      streamDownWarned = false;
    }
  } else if (!cfg.birdeyeApiKey) {
    log.warn("standalone mode has no wallet feed — switching to SDK mode for this tick");
    return checkForNewSignalsViaSDK();
  }

  // 1. Get fresh trades: the stream fills the buffer on its own; otherwise
  //    (or while the stream is down) poll a batch of wallets on Birdeye.
  if (!streamOk && cfg.birdeyeApiKey) {
    const r = await pollBatch({
      wallets: standaloneWallets,
      apiKey: cfg.birdeyeApiKey,
      batchSize: cfg.walletPollBatch
    });
    if (r.errors > 0 || r.newTrades > 0) {
      log.info(
        `🛰  poll: ${r.polled} wallets, +${r.newTrades} trades, ${r.errors} errs${r.rateLimited > 0 ? ` (${r.rateLimited} 429s)` : ""}`
      );
    }
  }
  buffer.prune();

  // Check buys that are now WALLET_SCORE_HORIZON_MIN old and update the
  // wallets' track records (a few price lookups per tick).
  if (walletStats) {
    await walletStats.evaluate(fetchPrice);
    await walletStats.save();
  }

  // Periodic buffer status (every 5 min)
  if (Date.now() - lastBufferReportMs > 5 * 60 * 1000) {
    const bs = bufferStats();
    if (walletStream) {
      const st = walletStream.stats();
      const skipped = Object.entries(st.skipped).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
      log.info(
        `📦 buffer: ${bs.size} trades | 📡 ${FEED_NAMES[resolvedFeed()]}: ${st.txs} txs, ${st.trades} trades, ${st.reconnects} reconnects, skipped: ${skipped}`
      );
    } else {
      log.info(`📦 buffer: ${bs.size} trades, ${bs.wallets_tracked} wallets ingested so far`);
    }
    if (walletStats) {
      const ws = walletStats.summary();
      const best = ws.best.map((b) => `${b.wallet.slice(0, 4)}… ${Math.round(b.winRate * 100)}% of ${b.checked}`).join(", ");
      log.info(`🧠 track records: ${ws.scored} wallets with 3+ checked buys, ${ws.pending} buys waiting to be checked${best ? ` | best: ${best}` : ""}`);
    }
    lastBufferReportMs = Date.now();
  }

  // 2. Run cluster + elite detection on the trade buffer
  const detected = detectLocal();

  // 2b. Sample holder counts for stealth detection (uses extra Birdeye CU)
  if (cfg.stealthSampleBatch > 0 && cfg.birdeyeApiKey) {
    try {
      const stealth = await sampleAndDetectStealth({
        apiKey: cfg.birdeyeApiKey,
        batchSize: cfg.stealthSampleBatch
      });
      if (stealth.signals.length > 0) {
        const s = stealthStats();
        log.info(`🦅 stealth: ${stealth.signals.length} new, ${s.tracked} tokens tracked`);
        detected.push(...stealth.signals);
      }
    } catch (e: any) {
      log.warn(`stealth sampler error: ${e?.message?.slice(0, 100)}`);
    }
  }

  for (const sig of detected) {
    await recordSignal(sig.id, {
      token: sig.tokenAddress,
      symbol: sig.tokenSymbol || sig.tokenAddress.slice(0, 6),
      kind: sig.kind,
      score: sig.score,
      buyers: sig.buyers,
      avgEntryUsd: sig.avgEntryUsd ?? null,
      firstBuyMs: sig.firstBuyMs ?? sig.detectedAtMs
    });
    if (sig.score < cfg.minScore) continue;
    // Map our local signal to the openPosition() interface (which expects a site Signal)
    const synthetic: Signal = {
      id: hashStringToInt(sig.id),
      token: { symbol: sig.tokenSymbol || sig.tokenAddress.slice(0, 6), name: null, address: sig.tokenAddress },
      kind: sig.kind as SignalKind,
      score: sig.score,
      detected_at: new Date(sig.detectedAtMs).toISOString(),
      cluster: { buyer_count: sig.buyerCount, combined_volume_usd: sig.combinedVolumeUsd },
      price: { at_signal: sig.priceAtSignal, now: sig.priceAtSignal },
      performance: { pnl_now_pct: null, pnl_1h_pct: null, pnl_6h_pct: null, pnl_24h_pct: null, peak_pct: null },
      meta: { standalone_detected: true, top_buyer_rank: sig.topBuyerRank },
      url: ""
    };
    if (!cfg.copyKinds.includes(synthetic.kind)) continue;
    for (const strategy of strategiesToOpen()) {
      const key = `${synthetic.id}:${strategy}`;
      if (positions[key]) continue;
      await openPosition(synthetic, strategy, {
        buyers: sig.buyers,
        avgEntryUsd: sig.avgEntryUsd ?? null,
        firstBuyMs: sig.firstBuyMs ?? sig.detectedAtMs
      });
    }
  }
}

function hashStringToInt(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

async function checkForNewSignals(): Promise<void> {
  return cfg.standalone ? checkForNewSignalsStandalone() : checkForNewSignalsViaSDK();
}

let safety: SafetyChecker | null = null;
let walletStats: WalletStats | null = null;

const dailyPnl = new DailyPnl();
const marketLookup = createMarketLookup();
const creatorBook = new CreatorBook();
let creatorLookup: ((mint: string) => Promise<string | null>) | null = null;
let recorder: Recorder | null = null;
const recordedSignals = new Set<string>();
// For the dashboard: the last price each held token was seen at, when the bot
// started, and when the last tick finished.
const lastPrices = new Map<string, { price: number; at: number }>();
const botStartedAt = Date.now();
let lastTickAt: number | null = null;

/** What the dashboard shows right now. Only plain numbers and names; no keys, wallets or secrets. */
function dashLive(): DashLive {
  const now = Date.now();
  const strategies = strategiesToOpen();
  const features = [
    cfg.safetyChecks ? "rug checks" : "",
    ladder.length ? "take-profit ladder" : "",
    cfg.volStops ? "volatility stops" : "",
    cfg.volSizing ? "volatility sizing" : "",
    cfg.flowFilter ? "sell-pressure filter" : "",
    creatorLookup && (cfg.maxPerCreator > 0 || cfg.creatorBanLosses > 0) ? "creator checks" : "",
    recorder ? "recording for replay" : ""
  ].filter(Boolean);
  return {
    mode: exec?.mode ?? "sim",
    strategy: cfg.strategy,
    feed: cfg.standalone ? FEED_NAMES[resolvedFeed()] : "site signals",
    feedOk: cfg.standalone && walletStream ? walletStream.healthy() : null,
    startedAt: botStartedAt,
    lastTickAt,
    stakeUsd: cfg.stakeUsd,
    maxOpen: cfg.maxOpenPositions,
    dailyLossLimitUsd: cfg.dailyLossLimitUsd,
    todayUsd: Object.fromEntries(strategies.map((s) => [s, Math.round(dailyPnl.today(s) * 100) / 100])),
    features,
    positions: Object.values(positions)
      .sort((a, b) => b.entryAtMs - a.entryAtMs)
      .map((pos) => {
        const lp = lastPrices.get(pos.tokenAddress);
        return {
          symbol: pos.symbol,
          address: pos.tokenAddress,
          strategy: pos.strategy,
          stakeUsd: pos.stakeUsd,
          entryPrice: pos.entryPrice,
          lastPrice: lp?.price ?? null,
          pnlPct: lp ? Math.round(((lp.price - pos.entryPrice) / pos.entryPrice) * 1000) / 10 : null,
          peakPct: Math.round(pos.peakSeen * 10) / 10,
          soldPct: pos.soldPct ?? 0,
          ageMin: (now - pos.entryAtMs) / 60000,
          slPct: pos.slPct ?? cfg.slPct,
          trailPct: pos.strategy === "hybrid" ? (pos.trailPct ?? cfg.trailPct) : null
        };
      })
  };
}

/** Record a signal once, with its price and hourly move, and start watching its token. */
async function recordSignal(id: string, s: { token: string; symbol: string; kind: string; score: number; buyers?: string[]; avgEntryUsd?: number | null; firstBuyMs?: number }): Promise<void> {
  if (!recorder || recordedSignals.has(id)) return;
  recordedSignals.add(id);
  if (recordedSignals.size > 5000) recordedSignals.clear();
  const [price, market, verdict, creator] = await Promise.all([
    fetchPrice(s.token),
    marketLookup(s.token),
    safety ? safety.check(s.token) : Promise.resolve(null),
    creatorLookup ? creatorLookup(s.token) : Promise.resolve(null)
  ]);
  recorder.signal({ ...s, price, volPct: market.vol, txns: market.txns, creator, safe: verdict?.ok, unsafe: verdict?.reasons });
  if (price != null) recorder.price(s.token, price);
}

/** Price-sample watched tokens that are due (a few lookups per tick). */
async function sampleWatched(): Promise<void> {
  if (!recorder) return;
  const held = new Set(Object.values(positions).map((p) => p.tokenAddress));
  for (const tk of recorder.due()) {
    if (held.has(tk)) continue; // checkExits records those
    const p = await fetchPrice(tk);
    if (p != null) recorder.price(tk, p);
  }
}
const dailyStopWarned = new Set<string>();

type SignalExtra = { buyers: string[]; avgEntryUsd: number | null; firstBuyMs: number };

async function skip(event: string, sig: Signal, strategy: StrategyTag, why: string, fields: Record<string, unknown> = {}) {
  const label = cfg.strategy === "both" ? ` [${strategy}]` : "";
  log.warn(`⏭  skipping #${sig.id}${label} $${sig.token.symbol}: ${why}`);
  await audit({ event, strategy, signal_id: sig.id, symbol: sig.token.symbol, address: sig.token.address, score: sig.score, ...fields });
}

async function openPosition(sig: Signal, strategy: StrategyTag, extra?: SignalExtra): Promise<void> {
  const label = cfg.strategy === "both" ? ` [${strategy}]` : "";

  // Risk caps first: they cost nothing to check
  if (cfg.maxOpenPositions > 0) {
    const open = Object.values(positions).filter((p) => p.strategy === strategy).length;
    if (open >= cfg.maxOpenPositions) {
      return skip("skipped_cap", sig, strategy, `already at MAX_OPEN_POSITIONS=${cfg.maxOpenPositions}`, { open });
    }
  }
  if (cfg.dailyLossLimitUsd > 0) {
    const today = dailyPnl.today(strategy);
    if (today <= -cfg.dailyLossLimitUsd) {
      const k = `${new Date().toISOString().slice(0, 10)}:${strategy}`;
      if (!dailyStopWarned.has(k)) {
        dailyStopWarned.add(k);
        log.warn(`🛑 ${strategy}: down $${(-today).toFixed(2)} today, at DAILY_LOSS_LIMIT_USD=${cfg.dailyLossLimitUsd}. No new buys until 00:00 UTC.`);
      }
      return skip("skipped_daily_loss", sig, strategy, "daily loss limit reached", { realized_today_usd: today });
    }
  }

  // Have the smart wallets already left?
  if (cfg.followSmartExits && extra && extra.buyers.length) {
    const s = soldFraction(buffer.recent(extra.firstBuyMs), extra.buyers, sig.token.address, extra.firstBuyMs);
    if (s.fraction >= cfg.smartExitFraction) {
      return skip("skipped_smart_sold", sig, strategy, `${s.sold} of ${s.of} smart wallets already sold`, { sold: s.sold, of: s.of });
    }
  }

  // Don't chase: compare today's price with what the smart wallets paid
  if (cfg.maxChasePct > 0) {
    const ref = extra?.avgEntryUsd ?? sig.price?.at_signal ?? null;
    if (ref) {
      const runUp = runUpPct(await fetchPrice(sig.token.address), ref);
      if (runUp != null && runUp > cfg.maxChasePct) {
        return skip("skipped_chase", sig, strategy, `already up ${runUp.toFixed(0)}% from the smart wallets' entry (MAX_CHASE_PCT=${cfg.maxChasePct})`, {
          run_up_pct: runUp
        });
      }
    }
  }

  // Who launched it, and how have their tokens gone for us? Looked up next to
  // the DexScreener read so the two waits overlap.
  const [market, creator] = await Promise.all([
    marketLookup(sig.token.address),
    creatorLookup ? creatorLookup(sig.token.address) : Promise.resolve(null)
  ]);
  if (creator) {
    const short = `${creator.slice(0, 4)}…${creator.slice(-4)}`;
    if (creatorBook.banned(strategy, creator, cfg.creatorBanLosses)) {
      const t = creatorBook.get(strategy, creator);
      return skip("skipped_creator", sig, strategy, `its creator ${short} has lost us money on ${t.losses} of ${t.trades} tokens (CREATOR_BAN_LOSSES=${cfg.creatorBanLosses})`, {
        creator,
        creator_trades: t.trades,
        creator_losses: t.losses,
        creator_realized_usd: t.realizedUsd
      });
    }
    if (cfg.maxPerCreator > 0) {
      const held = openFromCreator(Object.values(positions), strategy, creator);
      if (held >= cfg.maxPerCreator) {
        return skip("skipped_creator_cap", sig, strategy, `already holding ${held} token${held === 1 ? "" : "s"} from its creator ${short} (MAX_PER_CREATOR=${cfg.maxPerCreator})`, {
          creator,
          held
        });
      }
    }
  }

  // Are sellers outweighing buyers right now? (the DexScreener read above is
  // shared with the volatility stops below)
  const flow = sellSharePct(market.txns, cfg.flowMinTxns);
  if (cfg.flowFilter && flow && flow.pct > cfg.maxSellShare) {
    return skip("skipped_flow", sig, strategy, `sellers made ${flow.pct}% of the last ${flow.window}'s ${flow.txns} trades (MAX_SELL_SHARE=${cfg.maxSellShare})`, {
      sell_share_pct: flow.pct,
      flow_window: flow.window,
      flow_txns: flow.txns
    });
  }

  if (safety) {
    const verdict = await safety.check(sig.token.address);
    if (!verdict.ok) {
      log.warn(`⛔ skipping #${sig.id}${label} $${sig.token.symbol}: ${verdict.reasons.join("; ")}`);
      await audit({
        event: "skipped_unsafe",
        strategy,
        signal_id: sig.id,
        symbol: sig.token.symbol,
        address: sig.token.address,
        score: sig.score,
        reasons: verdict.reasons,
        liquidity_usd: verdict.liquidityUsd
      });
      return;
    }
  }
  const baseStake = stakeFor(sig.score, {
    stakeUsd: cfg.stakeUsd,
    minScore: cfg.minScore,
    scaling: cfg.stakeScaling,
    minMult: cfg.stakeMinMult,
    maxMult: cfg.stakeMaxMult
  });
  // Size the stops to this token's own price swings (or just record them when off)
  const volPct = market.vol;
  const vs =
    volPct == null
      ? null
      : volStops(volPct, {
          slMult: cfg.volSlMult,
          slMin: cfg.slMinPct,
          slMax: cfg.slMaxPct,
          trailMult: cfg.volTrailMult,
          trailMin: cfg.trailMinPct,
          trailMax: cfg.trailMaxPct
        });
  const useVol = cfg.volStops && vs != null;
  // Size to the token's swings (or just show what that would be when off)
  const sizedStake =
    vs == null
      ? null
      : volSizedStake(baseStake, cfg.slPct, vs.slPct, cfg.volSizeMinMult, stakeCeiling({ stakeUsd: cfg.stakeUsd, scaling: cfg.stakeScaling, maxMult: cfg.stakeMaxMult }));
  const stake = cfg.volSizing && sizedStake != null ? sizedStake : baseStake;
  const sizeNote =
    sizedStake == null || sizedStake === baseStake
      ? ""
      : cfg.volSizing
        ? ` (sized from $${baseStake} to its swings)`
        : ` (vol sizing would make it $${sizedStake})`;
  const stopNote =
    vs == null
      ? ""
      : useVol
        ? `  stops: SL -${vs.slPct}%, trail ${vs.trailPct}% (moves ~${volPct!.toFixed(0)}%/h)`
        : `  (vol stops would be SL -${vs.slPct}%, trail ${vs.trailPct}%; moves ~${volPct!.toFixed(0)}%/h)`;
  const flowNote =
    flow == null
      ? ""
      : `  sellers ${flow.pct}% of last ${flow.window}` +
        (!cfg.flowFilter && flow.pct > cfg.maxSellShare ? ` (flow filter would skip)` : "");
  log.hl(
    `🚨 NEW SIGNAL #${sig.id}${label}  $${sig.token.symbol}  ${sig.kind}  score ${Math.round(sig.score)}  → opening $${stake}${sizeNote}${stopNote}${flowNote}`
  );
  const result = await exec.buy(sig.token.address, stake, sig.token.symbol);
  if (!result.ok) {
    log.warn(`  buy failed: ${result.error}`);
    await audit({ event: "buy_failed", strategy, signal_id: sig.id, symbol: sig.token.symbol, error: result.error });
    return;
  }
  const key = `${sig.id}:${strategy}`;
  positions[key] = {
    key,
    strategy,
    signalId: sig.id,
    tokenAddress: sig.token.address,
    symbol: sig.token.symbol,
    kind: sig.kind,
    entryPrice: result.pricePaid,
    entryAtMs: Date.now(),
    tokens: result.tokensReceived,
    stakeUsd: stake,
    peakSeen: 0,
    atomicAmount: result.atomicAmount,
    decimals: result.decimals,
    sellAttempts: 0,
    followWallets: extra?.buyers.length ? extra.buyers : undefined,
    followSinceMs: extra?.buyers.length ? extra.firstBuyMs : undefined,
    slPct: useVol ? vs!.slPct : undefined,
    trailPct: useVol ? vs!.trailPct : undefined,
    creator: creator ?? undefined
  };
  await savePositions();
  await audit({
    event: "open",
    strategy,
    signal_id: sig.id,
    symbol: sig.token.symbol,
    address: sig.token.address,
    kind: sig.kind,
    score: sig.score,
    entry_price: result.pricePaid,
    tokens: result.tokensReceived,
    atomic_amount: result.atomicAmount,
    decimals: result.decimals,
    tx: result.txSig,
    note: result.note,
    stake_usd: stake,
    base_stake_usd: baseStake,
    vol_sized_stake_usd: sizedStake ?? undefined,
    vol_sizing: cfg.volSizing,
    vol_1h_pct: volPct ?? undefined,
    sl_pct: useVol ? vs!.slPct : cfg.slPct,
    trail_pct: useVol ? vs!.trailPct : cfg.trailPct,
    vol_stops: cfg.volStops,
    vol_sl_pct: vs?.slPct,
    vol_trail_pct: vs?.trailPct,
    sell_share_pct: flow?.pct,
    flow_window: flow?.window,
    flow_txns: flow?.txns,
    flow_filter: cfg.flowFilter,
    creator: creator ?? undefined
  });
}

async function checkExits(): Promise<void> {
  // Group positions by address to avoid duplicate price fetches when "both" mode has 2 per signal
  const byAddr = new Map<string, Position[]>();
  for (const pos of Object.values(positions)) {
    const arr = byAddr.get(pos.tokenAddress) ?? [];
    arr.push(pos);
    byAddr.set(pos.tokenAddress, arr);
  }

  for (const [addr, posList] of byAddr) {
    const price = await fetchPrice(addr);
    if (price == null) continue;
    recorder?.price(addr, price);
    lastPrices.set(addr, { price, at: Date.now() });

    for (const pos of posList) {
      const pnlPct = ((price - pos.entryPrice) / pos.entryPrice) * 100;
      if (pnlPct > pos.peakSeen) pos.peakSeen = pnlPct;
      const ageMin = (Date.now() - pos.entryAtMs) / 60000;

      // How many of the wallets that triggered the buy have sold since
      let smart: { sold: number; of: number; fraction: number } | null = null;
      if (cfg.followSmartExits && pos.followWallets?.length) {
        const since = pos.followSinceMs ?? pos.entryAtMs;
        smart = soldFraction(buffer.recent(since), pos.followWallets, pos.tokenAddress, since);
      }
      const action = nextAction(
        {
          strategy: pos.strategy,
          pnlPct,
          peakPct: pos.peakSeen,
          ageMin,
          rungsDone: pos.rungsDone ?? 0,
          smartSold: smart ? smart.fraction : null,
          slPct: pos.slPct,
          trailPct: pos.trailPct
        },
        exitParams()
      );
      if (action.kind === "close") {
        if (action.reason === "smart_exit" && smart) log.info(`👣 ${smart.sold} of ${smart.of} smart wallets sold $${pos.symbol}; following them out`);
        if (action.reason === "breakeven") log.info(`↩️  $${pos.symbol} fell back to its entry after a partial sell; selling the rest`);
        await closePosition(pos, price, pnlPct, ageMin, action.reason);
      } else if (action.kind === "partial") {
        await takePartial(pos, price, pnlPct, action);
      }
    }
  }
  await savePositions(); // persist peakSeen updates even for held positions
}

async function takePartial(pos: Position, price: number, pnlPct: number, due: { count: number; fraction: number }): Promise<void> {
  const stratLabel = cfg.strategy === "both" ? ` [${pos.strategy}]` : "";
  const remaining = 1 - (pos.soldPct ?? 0) / 100;
  // Share of what's held now: 25% of the original is a third of a 75% holding
  const share = Math.min(1, due.fraction / remaining);
  const tokensToSell = pos.tokens * share;
  const atomic = pos.atomicAmount ? sliceAtomic(pos.atomicAmount, share) : undefined;
  if (atomic === "0" || !(tokensToSell > 0)) {
    // Too small to sell: count the steps as done and keep the rest riding
    pos.rungsDone = (pos.rungsDone ?? 0) + due.count;
    return;
  }

  const attempts = pos.sellAttempts ?? 0;
  const slippageBps = Math.min(cfg.sellSlippageBps * 2 ** attempts, cfg.sellSlippageMaxBps);
  const result = await exec.sell(pos.tokenAddress, tokensToSell, pos.symbol, { atomicAmount: atomic, slippageBps });
  if (!result.ok) {
    pos.sellAttempts = attempts + 1;
    log.warn(`  partial sell failed (attempt ${pos.sellAttempts}, will retry next tick): ${result.error}`);
    await audit({
      event: "partial_failed",
      strategy: pos.strategy,
      signal_id: pos.signalId,
      symbol: pos.symbol,
      attempt: pos.sellAttempts,
      slippage_bps: slippageBps,
      error: result.error
    });
    return;
  }

  if (exec.mode === "live" && result.atomicAmount === "0") {
    // The wallet no longer holds this token: nothing is left to manage
    log.warn(`  $${pos.symbol}: wallet holds none of it any more; closing the position`);
    await audit({
      event: "close",
      strategy: pos.strategy,
      signal_id: pos.signalId,
      symbol: pos.symbol,
      address: pos.tokenAddress,
      reason: "empty",
      entry_price: pos.entryPrice,
      exit_price: price,
      peak_pct: pos.peakSeen,
      pnl_pct: pnlPct,
      realized_usd: pos.partialUsd ?? 0,
      final_leg_usd: 0,
      held_minutes: (Date.now() - pos.entryAtMs) / 60000,
      note: result.note
    });
    if (pos.creator) creatorBook.add(pos.strategy, pos.creator, pos.partialUsd ?? 0);
    delete positions[pos.key];
    return;
  }

  const legUsd = (pos.stakeUsd * due.fraction * pnlPct) / 100;
  const soldAtomic = result.atomicAmount ?? atomic;
  pos.tokens = Math.max(0, pos.tokens - tokensToSell);
  if (pos.atomicAmount && soldAtomic) {
    const left = BigInt(pos.atomicAmount) - BigInt(soldAtomic);
    pos.atomicAmount = (left > 0n ? left : 0n).toString();
  }
  pos.rungsDone = (pos.rungsDone ?? 0) + due.count;
  pos.soldPct = (pos.soldPct ?? 0) + due.fraction * 100;
  pos.partialUsd = (pos.partialUsd ?? 0) + legUsd;
  pos.sellAttempts = 0;
  dailyPnl.add(pos.strategy, legUsd);

  log.hl(
    `💰 PARTIAL TP${stratLabel}  $${pos.symbol}  +${pnlPct.toFixed(1)}%  → sold ${Math.round(due.fraction * 100)}% of the position (${legUsd >= 0 ? "+" : ""}$${legUsd.toFixed(2)}), ${Math.round(100 - pos.soldPct)}% still riding`
  );
  await audit({
    event: "partial",
    strategy: pos.strategy,
    signal_id: pos.signalId,
    symbol: pos.symbol,
    address: pos.tokenAddress,
    steps: due.count,
    sold_pct_of_original: due.fraction * 100,
    sold_pct_total: pos.soldPct,
    entry_price: pos.entryPrice,
    exit_price: price,
    pnl_pct: pnlPct,
    realized_usd: legUsd,
    tokens_sold: tokensToSell,
    atomic_sold: exec.mode === "live" ? soldAtomic : undefined,
    slippage_bps: exec.mode === "live" ? slippageBps : undefined,
    tx: result.txSig,
    note: result.note
  });
  await savePositions();
}

async function closePosition(
  pos: Position,
  exitPrice: number,
  pnlPct: number,
  ageMin: number,
  reason: ExitReason
): Promise<void> {
  const emoji = reason === "tp" || reason === "trail" ? "🟢" : reason === "sl" ? "🔴" : reason === "smart_exit" ? "👣" : reason === "breakeven" ? "↩️" : "🟡";
  const label =
    reason === "tp"
      ? "TP HIT"
      : reason === "trail"
        ? "TRAIL EXIT"
        : reason === "sl"
          ? "SL HIT"
          : reason === "smart_exit"
            ? "SMART EXIT"
            : reason === "breakeven"
              ? "BREAKEVEN STOP"
              : "TIMEOUT";
  const stratLabel = cfg.strategy === "both" ? ` [${pos.strategy}]` : "";
  log.hl(
    `${emoji} ${label}${stratLabel}  $${pos.symbol}  ${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(1)}%  → exit @ $${exitPrice.toPrecision(4)}  (peak ${pos.peakSeen.toFixed(1)}%, held ${Math.round(ageMin)}m)`
  );

  // Escalating slippage: start at SELL_SLIPPAGE_BPS and double on each failed
  // attempt, capped at SELL_SLIPPAGE_MAX_BPS. A stop-loss that can't fill
  // because slippage is too tight is worse than one that fills a bit lower.
  const attempts = pos.sellAttempts ?? 0;
  const slippageBps = Math.min(cfg.sellSlippageBps * 2 ** attempts, cfg.sellSlippageMaxBps);
  const result = await exec.sell(pos.tokenAddress, pos.tokens, pos.symbol, {
    atomicAmount: pos.atomicAmount,
    slippageBps
  });
  if (!result.ok) {
    pos.sellAttempts = attempts + 1;
    const nextBps = Math.min(cfg.sellSlippageBps * 2 ** pos.sellAttempts, cfg.sellSlippageMaxBps);
    log.warn(`  sell failed (attempt ${pos.sellAttempts}, will retry next tick at ${nextBps} bps): ${result.error}`);
    await audit({
      event: "sell_failed",
      strategy: pos.strategy,
      signal_id: pos.signalId,
      symbol: pos.symbol,
      attempt: pos.sellAttempts,
      slippage_bps: slippageBps,
      error: result.error
    });
    await savePositions();
    return;
  }

  // Only the part still held is sold here; earlier partial sells already counted
  const remaining = 1 - (pos.soldPct ?? 0) / 100;
  const finalLegUsd = (pos.stakeUsd * remaining * pnlPct) / 100;
  const realizedUsd = finalLegUsd + (pos.partialUsd ?? 0);
  dailyPnl.add(pos.strategy, finalLegUsd);
  log.info(
    `📝 ${exec.mode.toUpperCase()} SELL${stratLabel}  $${pos.symbol}  P&L ${realizedUsd >= 0 ? "+" : ""}$${realizedUsd.toFixed(2)}  (held ${Math.round(ageMin)}m)`
  );
  await audit({
    event: "close",
    strategy: pos.strategy,
    signal_id: pos.signalId,
    symbol: pos.symbol,
    address: pos.tokenAddress,
    reason,
    entry_price: pos.entryPrice,
    exit_price: exitPrice,
    peak_pct: pos.peakSeen,
    pnl_pct: pnlPct,
    realized_usd: realizedUsd,
    final_leg_usd: pos.soldPct ? finalLegUsd : undefined,
    sold_before_pct: pos.soldPct || undefined,
    held_minutes: ageMin,
    sell_attempts: attempts + 1,
    slippage_bps: exec.mode === "live" ? slippageBps : undefined,
    tx: result.txSig,
    note: result.note
  });
  if (pos.creator) creatorBook.add(pos.strategy, pos.creator, realizedUsd);
  delete positions[pos.key];
  await savePositions();
}

// ─── periodic strategy comparison (sim "both" mode only) ─────────────────────

let lastReportAtMs = Date.now();
async function reportPnlIfNeeded(): Promise<void> {
  if (cfg.strategy !== "both") return;
  if (Date.now() - lastReportAtMs < 30 * 60 * 1000) return; // every 30 min
  lastReportAtMs = Date.now();

  // Read closed trades from audit log + aggregate per strategy
  const auditFile = path.join(cfg.dataDir, "trades.jsonl");
  try {
    const text = await fs.readFile(auditFile, "utf8");
    const lines = text.split("\n").filter(Boolean);
    const tally = { fixed: { trades: 0, pnl: 0, wins: 0 }, hybrid: { trades: 0, pnl: 0, wins: 0 } };
    for (const line of lines) {
      try {
        const ev = JSON.parse(line);
        if (ev.event !== "close") continue;
        const k = ev.strategy as "fixed" | "hybrid";
        if (!tally[k]) continue;
        tally[k].trades++;
        tally[k].pnl += ev.realized_usd ?? 0;
        if ((ev.realized_usd ?? 0) > 0) tally[k].wins++;
      } catch {}
    }
    log.hl(
      `📊 STRATEGY SCOREBOARD — fixed: ${tally.fixed.trades} trades, ${tally.fixed.wins}W, $${tally.fixed.pnl.toFixed(0)}  ·  hybrid: ${tally.hybrid.trades} trades, ${tally.hybrid.wins}W, $${tally.hybrid.pnl.toFixed(0)}`
    );
  } catch {}
}

// ─── boot ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log("\n  @smartmoney/sniper-bot v0.1");
  console.log("  https://smart-money-sol.vercel.app\n");
  log.info(
    `config: strategy=${cfg.strategy}  TP +${cfg.tpPct}%  SL -${cfg.slPct}%  trail ${cfg.trailPct}% after +${cfg.tpTrailAfter}%  hold ${cfg.maxHoldMin}m  stake $${cfg.stakeUsd}  minScore ${cfg.minScore}  kinds [${cfg.copyKinds.join(",")}]  poll ${cfg.pollIntervalSec}s`
  );
  log.info(
    `price source: ${cfg.birdeyeApiKey ? "Birdeye (primary) + DexScreener (fallback)" : "DexScreener only — set BIRDEYE_API_KEY for better accuracy"}`
  );
  log.info(
    cfg.standalone
      ? {
          rpc: `🔄 STANDALONE MODE — watching wallets over the free Solana RPC websocket. Site API unused for signal sourcing.`,
          grpc: `🔄 STANDALONE MODE — streaming wallet trades over Yellowstone gRPC. Site API unused for signal sourcing.`,
          birdeye: `🔄 STANDALONE MODE — polling wallets directly via bot's Birdeye key. Site API unused for signal sourcing.`
        }[resolvedFeed()]
      : `📡 SDK MODE — pulling signals from site API at ${cfg.apiUrl}`
  );

  await initAudit(cfg.dataDir);
  await loadPositions();
  let auditText = "";
  try {
    auditText = await fs.readFile(path.join(cfg.dataDir, "trades.jsonl"), "utf8");
    dailyPnl.loadFromAudit(auditText);
    creatorBook.loadFromAudit(auditText);
  } catch {
    // no trade log yet
  }
  let dashboard: { close(): Promise<void> } | null = null;
  if (cfg.dashboard) {
    const stats = new AuditStats(auditText);
    onAudit((ev) => stats.add(ev));
    try {
      const d = await createDashboard({ host: cfg.dashboardHost, port: cfg.dashboardPort, password: cfg.dashboardPassword, live: dashLive, stats });
      dashboard = d;
      log.info(
        `📱 dashboard at ${d.url} (read only, password from DASHBOARD_PASSWORD)` +
          (cfg.dashboardHost === "127.0.0.1" || cfg.dashboardHost === "localhost" ? "; this computer only until DASHBOARD_HOST changes" : "; reachable from other devices on this network")
      );
    } catch (e: any) {
      log.error(`dashboard couldn't start on ${cfg.dashboardHost}:${cfg.dashboardPort}: ${String(e?.message ?? e).slice(0, 120)}. The bot keeps running without it.`);
    }
  }
  log.info(
    `📐 trade management: ${cfg.stakeScaling ? `stake $${(cfg.stakeUsd * cfg.stakeMinMult).toFixed(0)}-$${(cfg.stakeUsd * cfg.stakeMaxMult).toFixed(0)} by score` : `stake $${cfg.stakeUsd}`}` +
      `${cfg.maxChasePct > 0 ? `, skip if up >${cfg.maxChasePct}% from smart entry` : ""}` +
      `${cfg.followSmartExits ? `, sell when ${Math.round(cfg.smartExitFraction * 100)}% of the smart wallets sell` : ""}` +
      `${cfg.maxOpenPositions > 0 ? `, max ${cfg.maxOpenPositions} open` : ""}` +
      `${cfg.dailyLossLimitUsd > 0 ? `, stop for the day at -$${cfg.dailyLossLimitUsd}` : ""}` +
      `${ladder.length ? `, take profits ${ladder.map((r) => `${r.sellPct}% at +${r.gainPct}%`).join(", ")}` : ""}` +
      `${ladder.length && cfg.breakevenAfterPartial ? ", then stop the rest at entry" : ""}` +
      `${cfg.volStops ? `, stops sized to each token's swings (SL ${cfg.slMinPct}-${cfg.slMaxPct}%, trail ${cfg.trailMinPct}-${cfg.trailMaxPct}%)` : ""}` +
      ` (per strategy)`
  );

  if (cfg.safetyChecks) {
    safety = createSafetyChecker({
      rpcUrl: cfg.rpcUrl,
      minLiquidityUsd: cfg.minLiquidityUsd,
      allowMintAuthority: cfg.allowMintAuthority,
      allowFreezeAuthority: cfg.allowFreezeAuthority
    });
    log.info(
      `🛡  rug checks on: freeze/mint authority, Token-2022 traps${cfg.minLiquidityUsd > 0 ? `, liquidity ≥ $${cfg.minLiquidityUsd}` : ""}`
    );
  } else {
    log.warn("SAFETY_CHECKS=false: buying tokens without rug checks (sim only)");
  }
  if (cfg.creatorChecks && (cfg.maxPerCreator > 0 || cfg.creatorBanLosses > 0 || cfg.record)) {
    creatorLookup = createCreatorLookup({ rpcUrl: cfg.rpcUrl });
    const parts = [
      cfg.maxPerCreator > 0 ? `at most ${cfg.maxPerCreator} open per creator` : "",
      cfg.creatorBanLosses > 0 ? `skip creators after ${cfg.creatorBanLosses} losing tokens` : ""
    ].filter(Boolean);
    if (parts.length) log.info(`👤 creator checks on: ${parts.join(", ")} (per strategy)`);
  }
  configureScoring({ halfLifeMin: cfg.scoreHalfLifeMin > 0 ? cfg.scoreHalfLifeMin : Infinity });

  if (cfg.standalone) {
    if (!cfg.birdeyeApiKey) {
      log.info("No BIRDEYE_API_KEY: stealth detection is off and there is no polling fallback if the wallet feed drops.");
    }
    try {
      standaloneWallets = await loadWallets({
        dataDir: cfg.dataDir,
        apiUrl: cfg.apiUrl,
        topN: cfg.walletTopN,
        walletsFile: cfg.walletsFile || undefined
      });
    } catch (e: any) {
      log.error(`Wallet universe load failed: ${e?.message}`);
      log.warn("Falling back to SDK mode for this session — fix the site API, set WALLETS_FILE, or grab a cached wallets.json");
      cfg.standalone = false;
    }
  }

  if (cfg.standalone && cfg.walletLearning) {
    walletStats = createWalletStats({
      file: path.join(cfg.dataDir, "wallet-stats.json"),
      horizonMs: cfg.walletScoreHorizonMin * 60_000,
      winPct: cfg.walletWinPct
    });
    await walletStats.load();
    const ws = walletStats;
    buffer.onTrade((t) => ws.observe(t));
    configureScoring({ walletWeight: (w) => ws.weight(w) });
    log.info(
      `🧠 wallet learning on: a buy counts as a win if it's up ${cfg.walletWinPct}% after ${cfg.walletScoreHorizonMin}m (${ws.summary().wallets} wallets with history)`
    );
  }

  if (cfg.record) {
    const rec = createRecorder({
      dir: path.join(cfg.dataDir, "record"),
      watchMin: cfg.recordWatchMin,
      sampleSec: cfg.recordSampleSec,
      maxWatch: cfg.recordMaxWatch
    });
    recorder = rec;
    buffer.onTrade((t) => rec.trade(t));
    log.info(
      `🎞  recording trades, signals and prices to ${path.join(cfg.dataDir, "record")} for replay (npm run replay); RECORD=false turns it off`
    );
  }

  const feed = resolvedFeed();
  if (cfg.standalone && feed !== "birdeye") {
    await refreshSolPrice();
    if (!solPriceUsd) log.warn("No SOL price yet; SOL-quoted trades are skipped until one loads.");
    setInterval(() => void refreshSolPrice(), 60_000).unref();
    try {
      walletStream =
        feed === "grpc"
          ? await startWalletStream({
              endpoint: cfg.grpcEndpoint,
              xToken: cfg.grpcXToken,
              wallets: standaloneWallets,
              getSolPrice: () => solPriceUsd
            })
          : await startRpcFeed({
              rpcUrl: cfg.rpcUrl,
              wsUrl: cfg.rpcWsUrl || undefined,
              wallets: standaloneWallets,
              getSolPrice: () => solPriceUsd,
              maxRps: cfg.rpcMaxRps
            });
      // Give the connection a few seconds to open before the first tick.
      for (let i = 0; i < 50 && !walletStream.healthy(); i++) await new Promise((r) => setTimeout(r, 100));
    } catch (e: any) {
      log.error(`${FEED_NAMES[feed]} failed to start: ${e?.message}`);
      if (!cfg.birdeyeApiKey) process.exit(1);
      log.warn("Continuing with Birdeye polling.");
    }
  }

  if (cfg.live) {
    if (!cfg.walletSecret) {
      log.error("LIVE=true but WALLET_SECRET_KEY is empty — refusing to start.");
      process.exit(1);
    }
    try {
      if (!cfg.jupiterApiKey) {
        log.warn("⚠️  JUPITER_API_KEY is not set. Jupiter has deprecated the keyless lite API this falls back to; swaps may stop working. Get a free key at portal.jup.ag.");
      }
      exec = await createLiveExec(cfg.walletSecret, cfg.rpcUrl, {
        buySlippageBps: cfg.buySlippageBps,
        sellSlippageBps: cfg.sellSlippageBps,
        priorityLevel: cfg.priorityLevel,
        priorityMaxLamports: cfg.priorityMaxLamports,
        jupiterApiKey: cfg.jupiterApiKey
      });
    } catch (e: any) {
      log.error(`Live mode init failed: ${e?.message}`);
      process.exit(1);
    }
    await liveCountdown();
  } else {
    exec = createSimExec(fetchPrice);
    log.info(
      cfg.strategy === "both"
        ? "🧪 SIMULATION MODE — running fixed + hybrid in parallel. P&L scoreboard every 30 min."
        : "🧪 SIMULATION MODE — no real swaps. Set LIVE=true to enable Jupiter swaps."
    );
  }

  // Ticks run one after another, never on top of each other. The old
  // setInterval loop started a new tick every POLL_INTERVAL_SEC even if the last
  // one was still waiting on a swap, which could buy or sell the same token twice.
  let tick = 0;
  let stopping = false;
  let currentTick: Promise<void> | null = null;
  let nextTimer: NodeJS.Timeout | null = null;

  const loop = async () => {
    tick++;
    const startedAt = Date.now();
    try {
      await checkForNewSignals();
      await checkExits();
      await sampleWatched();
      await reportPnlIfNeeded();
    } catch (e: any) {
      log.error(`tick #${tick} error: ${e?.message?.slice(0, 200)}`);
    }
    const tookSec = (Date.now() - startedAt) / 1000;
    if (tookSec > cfg.pollIntervalSec && !stopping) {
      log.warn(`tick #${tick} took ${tookSec.toFixed(1)}s (longer than POLL_INTERVAL_SEC=${cfg.pollIntervalSec}); next tick starts right after`);
    }
  };

  const runTick = async (): Promise<void> => {
    if (stopping) return;
    const startedAt = Date.now();
    currentTick = loop();
    await currentTick;
    currentTick = null;
    lastTickAt = Date.now();
    if (stopping) return;
    const waitMs = Math.max(0, cfg.pollIntervalSec * 1000 - (Date.now() - startedAt));
    nextTimer = setTimeout(runTick, waitMs);
  };

  // Graceful shutdown: let an in-flight tick (possibly mid-swap) finish before
  // saving and exiting, so a landed swap isn't lost from positions.json.
  // A second Ctrl-C exits immediately.
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, async () => {
      if (stopping) {
        log.warn(`${sig} again — exiting now without waiting.`);
        await savePositions();
        process.exit(1);
      }
      stopping = true;
      if (nextTimer) clearTimeout(nextTimer);
      walletStream?.stop();
      log.warn(`\n${sig} received — finishing the current tick, then saving state... (Ctrl-C again to force)`);
      if (currentTick) {
        await Promise.race([currentTick, new Promise((r) => setTimeout(r, 60_000))]);
      }
      await savePositions();
      await walletStats?.save();
      await recorder?.flush();
      await dashboard?.close().catch(() => {});
      process.exit(0);
    });
  }

  await runTick();
}

main().catch((e) => {
  log.error(`fatal: ${e?.message}`);
  process.exit(1);
});
