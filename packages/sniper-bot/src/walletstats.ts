/**
 * Wallet track records: how often each tracked wallet's buys actually made money.
 *
 * Every buy a tracked wallet makes (from any feed) is noted with the price it
 * paid. WALLET_SCORE_HORIZON_MIN later (default 60) the bot looks up the
 * token's price again. If it's up at least WALLET_WIN_PCT (default 10%), that
 * buy counts as a win for the wallet, otherwise a loss.
 *
 * This checks every buy, not just the ones the bot copied, so a wallet that
 * gets marked down keeps being judged and can earn its way back.
 *
 * The record turns into a weight between 0.5 and 1.5 that detect.ts multiplies
 * into a signal's score:
 *   win rate  = (wins + 1) / (checked + 2)   — a wallet with no history sits at 0.5
 *   weight    = 0.5 + win rate               — so no history = 1.0 (no change)
 * The +1/+2 keeps one lucky or unlucky trade from swinging a wallet to the
 * extremes; it takes a run of results to move far from 1.0.
 *
 * Price lookups use the same free sources as the rest of the bot (DexScreener,
 * or Birdeye when you have a key). A token with no price at check time (no
 * pool with real liquidity left) is dropped rather than counted, because the
 * bot can't tell a rug from a token the price source never listed.
 *
 * Stored in DATA_DIR/wallet-stats.json so the learning survives restarts.
 */
import { promises as fs } from "fs";
import type { Trade } from "./poll.js";

export type WalletRecord = {
  checked: number; // buys that have been checked
  wins: number;
  sumPct: number; // sum of each checked buy's % move, for the average
  lastMs: number; // when the most recent check finished
};

type PendingBuy = {
  wallet: string;
  token: string;
  price: number; // USD per token the wallet paid
  atMs: number;
  tries: number; // price lookups that came back empty
};

export type WalletStatsOptions = {
  file: string;
  horizonMs: number;
  winPct: number;
  maxTokensPerTick?: number; // price lookups per evaluate() call
  maxPending?: number;
  minBuyUsd?: number; // ignore dust buys
};

export type WalletStats = {
  observe(t: Trade): void;
  weight(wallet: string): number;
  record(wallet: string): WalletRecord | undefined;
  evaluate(getPrice: (token: string) => Promise<number | null>, nowMs?: number): Promise<{ checked: number; dropped: number }>;
  summary(): { wallets: number; scored: number; pending: number; best: Array<{ wallet: string; winRate: number; checked: number }> };
  load(): Promise<void>;
  save(): Promise<void>;
};

const MAX_EMPTY_TRIES = 3;

export function winRate(r: WalletRecord | undefined): number {
  if (!r) return 0.5;
  return (r.wins + 1) / (r.checked + 2);
}

export function createWalletStats(opts: WalletStatsOptions): WalletStats {
  const maxTokensPerTick = opts.maxTokensPerTick ?? 10;
  const maxPending = opts.maxPending ?? 5000;
  const minBuyUsd = opts.minBuyUsd ?? 1;

  let stats: Record<string, WalletRecord> = {};
  // One pending check per wallet+token: a wallet buying the same token five
  // times in a row is one bet, not five.
  const pending = new Map<string, PendingBuy>();
  let dirty = false;

  function observe(t: Trade): void {
    if (t.side !== "buy") return;
    if (!t.priceUsd || !(t.priceUsd > 0) || !Number.isFinite(t.priceUsd)) return;
    if ((t.volumeUsd || 0) < minBuyUsd) return;
    // A buy we only hear about late (e.g. history backfilled after a restart)
    // would be judged over the wrong window, so skip it.
    if (Date.now() - t.blockTimeMs > opts.horizonMs / 4) return;
    const key = `${t.wallet}:${t.tokenAddress}`;
    if (pending.has(key)) return;
    if (pending.size >= maxPending) {
      // Map keeps insertion order: drop the oldest
      const oldest = pending.keys().next().value;
      if (oldest !== undefined) pending.delete(oldest);
    }
    pending.set(key, { wallet: t.wallet, token: t.tokenAddress, price: t.priceUsd, atMs: t.blockTimeMs, tries: 0 });
    dirty = true;
  }

  function weight(wallet: string): number {
    return 0.5 + winRate(stats[wallet]);
  }

  async function evaluate(getPrice: (token: string) => Promise<number | null>, nowMs = Date.now()) {
    // Group due checks by token so each token costs one price lookup
    const dueByToken = new Map<string, Array<[string, PendingBuy]>>();
    for (const entry of pending) {
      const p = entry[1];
      if (nowMs - p.atMs < opts.horizonMs) continue;
      const arr = dueByToken.get(p.token);
      if (arr) arr.push(entry);
      else if (dueByToken.size < maxTokensPerTick) dueByToken.set(p.token, [entry]);
    }

    let checked = 0;
    let dropped = 0;
    for (const [token, entries] of dueByToken) {
      let price: number | null = null;
      try {
        price = await getPrice(token);
      } catch {
        price = null;
      }
      for (const [key, p] of entries) {
        if (price == null || !(price > 0)) {
          p.tries++;
          if (p.tries >= MAX_EMPTY_TRIES) {
            pending.delete(key);
            dropped++;
          }
          continue;
        }
        const pct = ((price - p.price) / p.price) * 100;
        const r = (stats[p.wallet] ??= { checked: 0, wins: 0, sumPct: 0, lastMs: 0 });
        r.checked++;
        if (pct >= opts.winPct) r.wins++;
        // Cap one buy's effect on the average so a single 100x doesn't dominate it
        r.sumPct += Math.max(-100, Math.min(1000, pct));
        r.lastMs = nowMs;
        pending.delete(key);
        checked++;
      }
      dirty = true;
    }
    return { checked, dropped };
  }

  function summary() {
    const entries = Object.entries(stats);
    const scored = entries.filter(([, r]) => r.checked >= 3);
    const best = scored
      .map(([wallet, r]) => ({ wallet, winRate: winRate(r), checked: r.checked }))
      .sort((a, b) => b.winRate - a.winRate)
      .slice(0, 5);
    return { wallets: entries.length, scored: scored.length, pending: pending.size, best };
  }

  async function load(): Promise<void> {
    try {
      const j = JSON.parse(await fs.readFile(opts.file, "utf8")) as {
        stats?: Record<string, WalletRecord>;
        pending?: PendingBuy[];
      };
      stats = {};
      for (const [w, r] of Object.entries(j.stats ?? {})) {
        if (r && Number.isFinite(r.checked) && Number.isFinite(r.wins) && r.wins <= r.checked) {
          stats[w] = { checked: r.checked, wins: r.wins, sumPct: Number(r.sumPct) || 0, lastMs: Number(r.lastMs) || 0 };
        }
      }
      pending.clear();
      for (const p of j.pending ?? []) {
        if (p && typeof p.wallet === "string" && typeof p.token === "string" && p.price > 0 && Number.isFinite(p.atMs)) {
          pending.set(`${p.wallet}:${p.token}`, { ...p, tries: Number(p.tries) || 0 });
        }
      }
    } catch {
      // first run, or an unreadable file: start fresh
    }
    dirty = false;
  }

  async function save(): Promise<void> {
    if (!dirty) return;
    const body = JSON.stringify({ version: 1, stats, pending: [...pending.values()] });
    const tmp = `${opts.file}.tmp`;
    try {
      await fs.writeFile(tmp, body);
      await fs.rename(tmp, opts.file);
      dirty = false;
    } catch {
      // keep dirty so the next save tries again
    }
  }

  return { observe, weight, record: (w) => stats[w], evaluate, summary, load, save };
}
