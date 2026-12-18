#!/usr/bin/env node
import "dotenv/config";
/**
 * One-shot status command — runnable while the bot is alive in another shell.
 *
 *   npm run status
 *
 * Reads positions.json + trades.jsonl, fetches live prices for open positions,
 * prints a compact dashboard with per-strategy aggregates.
 */
import { promises as fs } from "fs";
import path from "path";
import { fetchWithTimeout } from "./http.js";

const DATA_DIR = process.env.DATA_DIR ?? "./data";
const BIRDEYE_KEY = process.env.BIRDEYE_API_KEY ?? "";

// ─── colors (no deps; minimal ANSI) ──────────────────────────────────────────

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const YELLOW = "\x1b[33m";

const green = (s: string) => `${GREEN}${s}${RESET}`;
const red = (s: string) => `${RED}${s}${RESET}`;
const cyan = (s: string) => `${CYAN}${s}${RESET}`;
const dim = (s: string) => `${DIM}${s}${RESET}`;
const bold = (s: string) => `${BOLD}${s}${RESET}`;
const yellow = (s: string) => `${YELLOW}${s}${RESET}`;

// ─── types (kept loose for forward-compat with positions.json shape) ─────────

type Position = {
  key: string;
  strategy: "fixed" | "hybrid";
  signalId: number;
  symbol: string;
  tokenAddress: string;
  kind: string;
  entryPrice: number;
  entryAtMs: number;
  tokens: number;
  stakeUsd: number;
  peakSeen: number;
};

type CloseEvent = {
  at: string;
  event: "close";
  strategy: "fixed" | "hybrid";
  signal_id: number;
  symbol: string;
  reason: "tp" | "sl" | "trail" | "timeout" | "smart_exit" | "breakeven" | "empty";
  pnl_pct: number;
  realized_usd: number;
  peak_pct: number;
  held_minutes: number;
};

// ─── price (mirrors index.ts logic) ──────────────────────────────────────────

async function fetchPrice(addr: string): Promise<number | null> {
  // Try Birdeye if key set
  if (BIRDEYE_KEY) {
    try {
      const r = await fetchWithTimeout(`https://public-api.birdeye.so/defi/price?address=${addr}`, {
        headers: { "x-api-key": BIRDEYE_KEY, "x-chain": "solana" }
      });
      if (r.ok) {
        const j = (await r.json()) as { success?: boolean; data?: { value?: number; updateUnixTime?: number } };
        const v = j.data?.value;
        const ageSec = Date.now() / 1000 - (j.data?.updateUnixTime || 0);
        if (j.success && v && v > 0 && ageSec < 1800) return v;
      }
    } catch {}
  }
  // DexScreener fallback
  try {
    const r = await fetchWithTimeout(`https://api.dexscreener.com/latest/dex/tokens/${addr}`);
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

// ─── helpers ─────────────────────────────────────────────────────────────────

function fmtAge(ms: number): string {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min}m`;
  if (min < 1440) return `${Math.floor(min / 60)}h${min % 60 ? `${min % 60}m` : ""}`;
  return `${Math.floor(min / 1440)}d`;
}

function pnlColor(pct: number): string {
  if (pct > 0) return green(`${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`);
  if (pct < 0) return red(`${pct.toFixed(1)}%`);
  return dim("0%");
}

function reasonEmoji(r: string): string {
  return r === "tp" || r === "trail" ? "🟢" : r === "sl" ? "🔴" : r === "smart_exit" ? "👣" : r === "breakeven" ? "↩️" : "🟡";
}

// ─── main ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log();
  console.log(`  ${bold("@smartmoney/sniper-bot — status")}`);
  console.log(`  ${dim(new Date().toISOString())}`);
  console.log();

  // Open positions
  let positions: Record<string, Position> = {};
  try {
    const txt = await fs.readFile(path.join(DATA_DIR, "positions.json"), "utf8");
    positions = JSON.parse(txt);
  } catch {
    /* no positions file yet — fresh install */
  }

  const posList = Object.values(positions);
  console.log(`  ${bold(`OPEN POSITIONS (${posList.length})`)}`);
  if (posList.length === 0) {
    console.log(`  ${dim("  (none)")}`);
  } else {
    // Fetch live prices in parallel (one per unique address — strategies share)
    const uniqAddrs = [...new Set(posList.map((p) => p.tokenAddress))];
    const priceByAddr = new Map<string, number | null>();
    await Promise.all(
      uniqAddrs.map(async (a) => {
        priceByAddr.set(a, await fetchPrice(a));
      })
    );

    posList
      .sort((a, b) => a.entryAtMs - b.entryAtMs)
      .forEach((p) => {
        const live = priceByAddr.get(p.tokenAddress);
        const pnl = live != null ? ((live - p.entryPrice) / p.entryPrice) * 100 : null;
        const age = fmtAge(Date.now() - p.entryAtMs);
        const trailReady = p.strategy === "hybrid" && p.peakSeen >= 100 ? cyan(" [TRAIL ARMED]") : "";
        const pnlStr = pnl == null ? dim("price unavailable") : pnlColor(pnl);
        const peakStr = p.peakSeen > 0 ? `peak ${green(`+${p.peakSeen.toFixed(1)}%`)}` : dim("peak —");
        console.log(
          `  ${dim("[")}${p.strategy.padEnd(6)}${dim("]")}  $${p.symbol.padEnd(14)}  entry $${p.entryPrice.toPrecision(4).padEnd(10)}  age ${age.padEnd(5)}  ${peakStr.padEnd(20)}  now ${pnlStr}${trailReady}`
        );
      });
  }

  console.log();

  // Closed trades — read entire jsonl, aggregate per strategy
  let closed: CloseEvent[] = [];
  try {
    const txt = await fs.readFile(path.join(DATA_DIR, "trades.jsonl"), "utf8");
    closed = txt
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line) as CloseEvent;
        } catch {
          return null;
        }
      })
      .filter((e): e is CloseEvent => e !== null && e.event === "close");
  } catch {
    /* no trades log yet */
  }

  const last24h = closed.filter((e) => Date.parse(e.at) > Date.now() - 24 * 3600 * 1000);
  console.log(`  ${bold(`CLOSED TRADES (${closed.length} total · ${last24h.length} in last 24h)`)}`);

  type Tally = { trades: number; wins: number; losses: number; pnl: number };
  const tally: Record<string, Tally> = {
    fixed: { trades: 0, wins: 0, losses: 0, pnl: 0 },
    hybrid: { trades: 0, wins: 0, losses: 0, pnl: 0 }
  };
  for (const c of closed) {
    const t = tally[c.strategy];
    if (!t) continue;
    t.trades++;
    t.pnl += c.realized_usd ?? 0;
    if ((c.realized_usd ?? 0) > 0) t.wins++;
    else if ((c.realized_usd ?? 0) < 0) t.losses++;
  }

  if (closed.length === 0) {
    console.log(`  ${dim("  (none yet)")}`);
  } else {
    for (const [strat, t] of Object.entries(tally)) {
      if (t.trades === 0) continue;
      const avg = t.pnl / t.trades / 100; // assuming $100 stake
      const pnlStr = t.pnl >= 0 ? green(`+$${t.pnl.toFixed(2)}`) : red(`-$${Math.abs(t.pnl).toFixed(2)}`);
      const avgStr = avg >= 0 ? green(`+${(avg * 100).toFixed(1)}%`) : red(`${(avg * 100).toFixed(1)}%`);
      const winRate = t.trades > 0 ? ((t.wins / t.trades) * 100).toFixed(0) : "-";
      console.log(
        `  ${dim("[")}${strat.padEnd(6)}${dim("]")}  ${t.trades.toString().padStart(3)} trades  ${t.wins}W ${t.losses}L  ${pnlStr.padEnd(20)}  ${dim(`(${avgStr}/trade · ${winRate}% win)`)}`
      );
    }
  }

  console.log();

  // Last 5 exits
  if (closed.length > 0) {
    console.log(`  ${bold(`LAST 5 EXITS`)}`);
    closed
      .slice(-5)
      .reverse()
      .forEach((c) => {
        const t = new Date(c.at);
        const ts = `${t.getUTCHours().toString().padStart(2, "0")}:${t.getUTCMinutes().toString().padStart(2, "0")}`;
        const pnlStr = c.realized_usd >= 0 ? green(`+$${c.realized_usd.toFixed(2)}`) : red(`-$${Math.abs(c.realized_usd).toFixed(2)}`);
        const peakStr = c.peak_pct != null ? dim(`peak ${c.peak_pct.toFixed(0)}%`) : "";
        console.log(
          `  ${dim(ts)} ${reasonEmoji(c.reason)} ${dim("[")}${c.strategy.padEnd(6)}${dim("]")}  $${c.symbol.padEnd(14)}  ${pnlColor(c.pnl_pct).padEnd(18)}  ${(c.reason as string).padEnd(8)}  ${pnlStr}  ${peakStr}`
        );
      });
  }
  console.log();
}

main().catch((e) => {
  console.error(red(`fatal: ${e?.message}`));
  process.exit(1);
});
