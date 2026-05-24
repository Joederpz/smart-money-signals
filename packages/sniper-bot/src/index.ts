#!/usr/bin/env node
/**
 * @smartmoney/sniper-bot — copies Smart Money Signals with a disciplined
 * TP/SL exit strategy. Simulation by default; live mode requires LIVE=true
 * and a wallet secret key.
 *
 * See README.md for usage. The defaults match what /track-record's
 * BacktestSimulator simulates, so realized P&L from this bot should track
 * the public hit rate the dashboard claims.
 */
import { SmartMoney, type Signal, type SignalKind } from "@smartmoney/sdk";
import { promises as fs } from "fs";
import path from "path";
import { audit, initAudit, log } from "./log.js";
import { createSimExec, createLiveExec, liveCountdown, type Exec } from "./exec.js";

// ─── config (env-driven, with safe defaults) ─────────────────────────────────

const cfg = {
  tpPct: Number(process.env.TP_PCT ?? 50),
  slPct: Number(process.env.SL_PCT ?? 20),
  maxHoldMin: Number(process.env.MAX_HOLD_MIN ?? 240),
  stakeUsd: Number(process.env.STAKE_USD ?? 100),
  minScore: Number(process.env.MIN_SCORE ?? 60),
  copyKinds: (process.env.COPY_KINDS ?? "buy,elite,stealth,graduation")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean) as SignalKind[],
  pollIntervalSec: Number(process.env.POLL_INTERVAL_SEC ?? 20),
  live: process.env.LIVE === "true",
  walletSecret: process.env.WALLET_SECRET_KEY ?? "",
  rpcUrl: process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com",
  dataDir: process.env.DATA_DIR ?? "./data",
  apiUrl: process.env.SMS_API_URL ?? "https://smart-money-sol.vercel.app"
};

// ─── position store (single JSON file) ───────────────────────────────────────

type Position = {
  signalId: number;
  tokenAddress: string;
  symbol: string;
  kind: SignalKind;
  entryPrice: number;
  entryAtMs: number;
  tokens: number;
  stakeUsd: number;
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

// ─── price source (DexScreener — free, no key, accurate enough for TP/SL) ────

async function fetchPrice(tokenAddress: string): Promise<number | null> {
  try {
    const r = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${tokenAddress}`);
    if (!r.ok) return null;
    const j = (await r.json()) as { pairs?: Array<{ priceUsd?: string; liquidity?: { usd?: number } }> };
    // Pick the highest-liquidity pair; cheap pools give garbage prices.
    const pairs = (j.pairs || []).filter((p) => (p.liquidity?.usd ?? 0) >= 100);
    pairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
    const p = parseFloat(pairs[0]?.priceUsd || "");
    return isNaN(p) ? null : p;
  } catch {
    return null;
  }
}

// ─── main: SDK polling + open/close cycle ────────────────────────────────────

const sms = new SmartMoney({ baseUrl: cfg.apiUrl, userAgent: "@smartmoney/sniper-bot v0.1" });
let exec: Exec;

async function checkForNewSignals(): Promise<void> {
  const since = new Date(Date.now() - 5 * 60 * 1000); // last 5 min
  let resp;
  try {
    resp = await sms.signals.list({ minScore: cfg.minScore, since, limit: 20 });
  } catch (e: any) {
    log.warn(`SMS API error: ${e?.message?.slice(0, 100)}`);
    return;
  }

  for (const sig of resp.data) {
    if (!cfg.copyKinds.includes(sig.kind)) continue;
    if (positions[sig.token.address]) continue;        // already in this token
    if (Object.values(positions).some((p) => p.signalId === sig.id)) continue; // dedupe by id
    await openPosition(sig);
  }
}

async function openPosition(sig: Signal): Promise<void> {
  log.hl(
    `🚨 NEW SIGNAL #${sig.id}  $${sig.token.symbol}  ${sig.kind}  score ${sig.score}  → opening $${cfg.stakeUsd} position`
  );
  const result = await exec.buy(sig.token.address, cfg.stakeUsd, sig.token.symbol);
  if (!result.ok) {
    log.warn(`  buy failed: ${result.error}`);
    await audit({ event: "buy_failed", signal_id: sig.id, symbol: sig.token.symbol, error: result.error });
    return;
  }
  positions[sig.token.address] = {
    signalId: sig.id,
    tokenAddress: sig.token.address,
    symbol: sig.token.symbol,
    kind: sig.kind,
    entryPrice: result.pricePaid,
    entryAtMs: Date.now(),
    tokens: result.tokensReceived,
    stakeUsd: cfg.stakeUsd
  };
  await savePositions();
  await audit({
    event: "open",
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
  for (const [addr, pos] of Object.entries(positions)) {
    const price = await fetchPrice(addr);
    if (price == null) continue;
    const pnlPct = ((price - pos.entryPrice) / pos.entryPrice) * 100;
    const ageMin = (Date.now() - pos.entryAtMs) / 60000;

    let reason: "tp" | "sl" | "timeout" | null = null;
    if (pnlPct >= cfg.tpPct) reason = "tp";
    else if (pnlPct <= -cfg.slPct) reason = "sl";
    else if (ageMin >= cfg.maxHoldMin) reason = "timeout";

    if (reason) {
      await closePosition(addr, pos, price, pnlPct, ageMin, reason);
    }
  }
}

async function closePosition(
  addr: string,
  pos: Position,
  exitPrice: number,
  pnlPct: number,
  ageMin: number,
  reason: "tp" | "sl" | "timeout"
): Promise<void> {
  const emoji = reason === "tp" ? "🟢" : reason === "sl" ? "🔴" : "🟡";
  const label = reason === "tp" ? "TP HIT" : reason === "sl" ? "SL HIT" : "TIMEOUT";
  log.hl(
    `${emoji} ${label}  $${pos.symbol}  ${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(1)}%  → exit @ $${exitPrice.toPrecision(4)}  (held ${Math.round(ageMin)}m)`
  );

  const result = await exec.sell(addr, pos.tokens, pos.symbol);
  if (!result.ok) {
    log.warn(`  sell failed (will retry next tick): ${result.error}`);
    return; // keep position so we retry
  }

  const realizedUsd = (pos.stakeUsd * pnlPct) / 100;
  log.info(
    `📝 ${exec.mode.toUpperCase()} SELL $${pos.symbol}  P&L ${realizedUsd >= 0 ? "+" : ""}$${realizedUsd.toFixed(2)}  (held ${Math.round(ageMin)}m)`
  );
  await audit({
    event: "close",
    signal_id: pos.signalId,
    symbol: pos.symbol,
    address: addr,
    reason,
    entry_price: pos.entryPrice,
    exit_price: exitPrice,
    pnl_pct: pnlPct,
    realized_usd: realizedUsd,
    held_minutes: ageMin
  });
  delete positions[addr];
  await savePositions();
}

// ─── boot ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log("\n  @smartmoney/sniper-bot v0.1");
  console.log("  https://smart-money-sol.vercel.app\n");
  log.info(
    `config: TP +${cfg.tpPct}%  SL -${cfg.slPct}%  hold ${cfg.maxHoldMin}m  stake $${cfg.stakeUsd}  minScore ${cfg.minScore}  kinds [${cfg.copyKinds.join(",")}]  poll ${cfg.pollIntervalSec}s`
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
    log.info("🧪 SIMULATION MODE — no real swaps. Set LIVE=true to enable Jupiter swaps.");
  }

  // Initial scan, then poll on interval. Exit check piggybacks on every tick.
  let tick = 0;
  const loop = async () => {
    tick++;
    try {
      await checkForNewSignals();
      await checkExits();
    } catch (e: any) {
      log.error(`tick #${tick} error: ${e?.message?.slice(0, 200)}`);
    }
  };
  await loop();
  setInterval(loop, cfg.pollIntervalSec * 1000);

  // Graceful shutdown — flush state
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
