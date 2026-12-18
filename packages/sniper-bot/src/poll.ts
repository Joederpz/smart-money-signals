/**
 * Wallet poller: hits Birdeye's /trader/txs/seek_by_time per wallet, dedupes
 * new trades into an in-memory ring buffer, returns fresh trades for detection.
 *
 * Rate-limit aware: polls a BATCH per tick rather than all wallets at once.
 * With 100 wallets and a batch of 10 per 20s tick, full cycle = 200s = ~3.3 min.
 * Each wallet trader call is ~30 CU on Birdeye. 100 wallets × 18 polls/hr = 54k
 * CU/hr just for polling — about 4 days of free-tier monthly budget per key.
 */
import { log } from "./log.js";
import { fetchWithTimeout } from "./http.js";
import type { Wallet } from "./wallets.js";

export type Trade = {
  wallet: string;
  walletRank?: number | null;
  tokenAddress: string;
  tokenSymbol: string | null;
  side: "buy" | "sell";
  priceUsd: number | null;
  volumeUsd: number;
  blockTimeMs: number;
  txHash: string;
};

// Ring buffer: keeps last LOOKBACK_MS of trades in memory. Auto-evicts on push.
const LOOKBACK_MS = 6 * 60 * 60 * 1000; // 6 hours
const MAX_BUFFER = 50_000;

class TradeBuffer {
  private trades: Trade[] = [];
  private seen = new Set<string>(); // txHash:tokenAddress:side dedup key
  private listeners: Array<(t: Trade) => void> = [];

  push(t: Trade): boolean {
    const k = `${t.txHash}:${t.tokenAddress}:${t.side}`;
    if (this.seen.has(k)) return false;
    this.seen.add(k);
    this.trades.push(t);
    for (const fn of this.listeners) {
      try {
        fn(t);
      } catch {
        // a listener's bug must never drop a trade from the buffer
      }
    }
    return true;
  }

  /** Called once for every new (deduped) trade, whichever feed pushed it. */
  onTrade(fn: (t: Trade) => void): void {
    this.listeners.push(fn);
  }

  prune() {
    const cutoff = Date.now() - LOOKBACK_MS;
    while (this.trades.length > MAX_BUFFER || (this.trades.length > 0 && this.trades[0]!.blockTimeMs < cutoff)) {
      const removed = this.trades.shift()!;
      // Dedup keys age out with the trades; clean periodically (every 1000 evictions)
      this.seen.delete(`${removed.txHash}:${removed.tokenAddress}:${removed.side}`);
    }
  }

  recent(sinceMs: number): Trade[] {
    return this.trades.filter((t) => t.blockTimeMs >= sinceMs);
  }

  size(): number {
    return this.trades.length;
  }
}

export const buffer = new TradeBuffer();

// Round-robin cursor so we cycle through all wallets across ticks
let pollCursor = 0;
// Per-wallet last-poll watermark (block_time we've already seen)
const lastSeenByWallet = new Map<string, number>();

export async function pollBatch(opts: {
  wallets: Wallet[];
  apiKey: string;
  batchSize: number;
}): Promise<{ polled: number; newTrades: number; errors: number; rateLimited: number }> {
  if (!opts.wallets.length || !opts.apiKey) {
    return { polled: 0, newTrades: 0, errors: 0, rateLimited: 0 };
  }

  const batch: Wallet[] = [];
  for (let i = 0; i < opts.batchSize && i < opts.wallets.length; i++) {
    const w = opts.wallets[(pollCursor + i) % opts.wallets.length];
    if (w) batch.push(w);
  }
  pollCursor = (pollCursor + opts.batchSize) % opts.wallets.length;

  let polled = 0,
    newTrades = 0,
    errors = 0,
    rateLimited = 0;

  for (const w of batch) {
    const since = lastSeenByWallet.get(w.address) ?? Math.floor((Date.now() - LOOKBACK_MS) / 1000);
    try {
      const trades = await fetchWalletTrades(w, opts.apiKey, since);
      polled++;
      for (const t of trades) {
        if (buffer.push(t)) newTrades++;
      }
      const newest = trades.reduce((max, t) => Math.max(max, Math.floor(t.blockTimeMs / 1000)), since);
      lastSeenByWallet.set(w.address, newest);
    } catch (e: any) {
      errors++;
      if (String(e?.message || "").includes("429") || String(e?.message || "").includes("Too many")) {
        rateLimited++;
      }
    }
  }
  buffer.prune();
  return { polled, newTrades, errors, rateLimited };
}

async function fetchWalletTrades(w: Wallet, apiKey: string, sinceSec: number): Promise<Trade[]> {
  const beforeTime = Math.floor(Date.now() / 1000);
  const url = `https://public-api.birdeye.so/trader/txs/seek_by_time?address=${w.address}&limit=100&offset=0&before_time=${beforeTime}`;
  const r = await fetchWithTimeout(url, {
    headers: { "x-api-key": apiKey, "x-chain": "solana" }
  });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    throw new Error(`Birdeye trader ${r.status}: ${body.slice(0, 120)}`);
  }
  const j = (await r.json()) as { success?: boolean; data?: { items?: any[] } };
  if (!j.success) return [];
  const items = j.data?.items || [];
  const out: Trade[] = [];
  for (const it of items) {
    const blockTimeSec = it.block_unix_time ?? it.blockUnixTime;
    if (!blockTimeSec || blockTimeSec <= sinceSec) continue;
    // Birdeye returns {base, quote} per trade. The "side" we care about is the wallet's
    // perspective on the non-quote token. Quote tokens: SOL, USDC, USDT, etc.
    const base = it.base, quote = it.quote;
    if (!base || !quote) continue;
    const QUOTES = new Set([
      "So11111111111111111111111111111111111111112",
      "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"
    ]);
    let tokenSide: any, side: "buy" | "sell";
    if (QUOTES.has(base.address) && !QUOTES.has(quote.address)) {
      tokenSide = quote;
      side = quote.type_swap === "to" ? "buy" : "sell";
    } else if (QUOTES.has(quote.address) && !QUOTES.has(base.address)) {
      tokenSide = base;
      side = base.type_swap === "to" ? "buy" : "sell";
    } else {
      continue; // both quotes or both non-quote — skip
    }
    out.push({
      wallet: w.address,
      walletRank: w.rank ?? null,
      tokenAddress: tokenSide.address,
      tokenSymbol: tokenSide.symbol || null,
      side,
      priceUsd: typeof tokenSide.price === "number" ? tokenSide.price : null,
      volumeUsd: Math.abs(Number(tokenSide.ui_amount || 0) * (tokenSide.price || 0)),
      blockTimeMs: blockTimeSec * 1000,
      txHash: it.tx_hash || ""
    });
  }
  return out;
}

export function bufferStats() {
  return { size: buffer.size(), wallets_tracked: lastSeenByWallet.size };
}
