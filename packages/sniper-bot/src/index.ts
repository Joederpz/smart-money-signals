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
import { audit, initAudit, log } from "./log.js";
import { createSimExec, createLiveExec, liveCountdown, type Exec } from "./exec.js";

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
  birdeyeApiKey: process.env.BIRDEYE_API_KEY ?? ""
};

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
    const r = await fetch(`https://public-api.birdeye.so/defi/price?address=${tokenAddress}`, {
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
    const r = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${tokenAddress}`);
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

type ExitDecision = { exit: boolean; reason?: "tp" | "sl" | "trail" | "timeout" };

function decideFixed(pnlPct: number, ageMin: number): ExitDecision {
  if (pnlPct >= cfg.tpPct) return { exit: true, reason: "tp" };
  if (pnlPct <= -cfg.slPct) return { exit: true, reason: "sl" };
  if (ageMin >= cfg.maxHoldMin) return { exit: true, reason: "timeout" };
  return { exit: false };
}

function decideHybrid(pnlPct: number, peakSeen: number, ageMin: number): ExitDecision {
  // Phase 1 (peak < trail-activation threshold): standard SL
  if (peakSeen < cfg.tpTrailAfter) {
    if (pnlPct <= -cfg.slPct) return { exit: true, reason: "sl" };
    if (ageMin >= cfg.maxHoldMin) return { exit: true, reason: "timeout" };
    return { exit: false };
  }
  // Phase 2 (we hit +TP_TRAIL_AFTER once): trail TRAIL_PCT from highest peak,
  // but never exit below TP_TRAIL_AFTER (lock in that floor)
  const trailFloor = (peakSeen + 100) * (1 - cfg.trailPct / 100) - 100;
  const exitFloor = Math.max(trailFloor, cfg.tpTrailAfter);
  if (pnlPct <= exitFloor) return { exit: true, reason: "trail" };
  if (ageMin >= cfg.maxHoldMin) return { exit: true, reason: "timeout" };
  return { exit: false };
}

// ─── main signal-handling loop ───────────────────────────────────────────────

const sms = new SmartMoney({ baseUrl: cfg.apiUrl, userAgent: "@smartmoney/sniper-bot v0.1" });
let exec: Exec;

function strategiesToOpen(): StrategyTag[] {
  if (cfg.strategy === "both") return ["fixed", "hybrid"];
  return [cfg.strategy];
}

async function checkForNewSignals(): Promise<void> {
  const since = new Date(Date.now() - 5 * 60 * 1000);
  let resp;
  try {
    resp = await sms.signals.list({ minScore: cfg.minScore, since, limit: 20 });
  } catch (e: any) {
    log.warn(`SMS API error: ${e?.message?.slice(0, 100)}`);
    return;
  }

  for (const sig of resp.data) {
    if (!cfg.copyKinds.includes(sig.kind)) continue;
    for (const strategy of strategiesToOpen()) {
      const key = `${sig.id}:${strategy}`;
      if (positions[key]) continue;
      await openPosition(sig, strategy);
    }
  }
}

async function openPosition(sig: Signal, strategy: StrategyTag): Promise<void> {
  const label = cfg.strategy === "both" ? ` [${strategy}]` : "";
  log.hl(
    `🚨 NEW SIGNAL #${sig.id}${label}  $${sig.token.symbol}  ${sig.kind}  score ${sig.score}  → opening $${cfg.stakeUsd}`
  );
  const result = await exec.buy(sig.token.address, cfg.stakeUsd, sig.token.symbol);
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
    stakeUsd: cfg.stakeUsd,
    peakSeen: 0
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
    stake_usd: cfg.stakeUsd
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

    for (const pos of posList) {
      const pnlPct = ((price - pos.entryPrice) / pos.entryPrice) * 100;
      if (pnlPct > pos.peakSeen) pos.peakSeen = pnlPct;
      const ageMin = (Date.now() - pos.entryAtMs) / 60000;

      const decision =
        pos.strategy === "fixed"
          ? decideFixed(pnlPct, ageMin)
          : decideHybrid(pnlPct, pos.peakSeen, ageMin);

      if (decision.exit) {
        await closePosition(pos, price, pnlPct, ageMin, decision.reason!);
      }
    }
  }
  await savePositions(); // persist peakSeen updates even for held positions
}

async function closePosition(
  pos: Position,
  exitPrice: number,
  pnlPct: number,
  ageMin: number,
  reason: "tp" | "sl" | "trail" | "timeout"
): Promise<void> {
  const emoji = reason === "tp" || reason === "trail" ? "🟢" : reason === "sl" ? "🔴" : "🟡";
  const label = reason === "tp" ? "TP HIT" : reason === "trail" ? "TRAIL EXIT" : reason === "sl" ? "SL HIT" : "TIMEOUT";
  const stratLabel = cfg.strategy === "both" ? ` [${pos.strategy}]` : "";
  log.hl(
    `${emoji} ${label}${stratLabel}  $${pos.symbol}  ${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(1)}%  → exit @ $${exitPrice.toPrecision(4)}  (peak ${pos.peakSeen.toFixed(1)}%, held ${Math.round(ageMin)}m)`
  );

  const result = await exec.sell(pos.tokenAddress, pos.tokens, pos.symbol);
  if (!result.ok) {
    log.warn(`  sell failed (will retry next tick): ${result.error}`);
    return;
  }

  const realizedUsd = (pos.stakeUsd * pnlPct) / 100;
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
    held_minutes: ageMin
  });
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

  await initAudit(cfg.dataDir);
  await loadPositions();

  if (cfg.live) {
    if (!cfg.walletSecret) {
      log.error("LIVE=true but WALLET_SECRET_KEY is empty — refusing to start.");
      process.exit(1);
    }
    try {
      exec = await createLiveExec(cfg.walletSecret, cfg.rpcUrl);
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

  let tick = 0;
  const loop = async () => {
    tick++;
    try {
      await checkForNewSignals();
      await checkExits();
      await reportPnlIfNeeded();
    } catch (e: any) {
      log.error(`tick #${tick} error: ${e?.message?.slice(0, 200)}`);
    }
  };
  await loop();
  setInterval(loop, cfg.pollIntervalSec * 1000);

  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, async () => {
      log.warn(`\n${sig} received — flushing state...`);
      await savePositions();
      process.exit(0);
    });
  }
}

main().catch((e) => {
  log.error(`fatal: ${e?.message}`);
  process.exit(1);
});
