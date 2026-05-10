/**
 * Standalone wallet poller — designed to run on a Hetzner / VPS via cron.
 * Bypasses Vercel function timeouts entirely. Hits Birdeye + Supabase
 * directly, no Next.js runtime needed.
 *
 * Usage:
 *   tsx worker/poll-wallets.ts
 *
 * Env (worker/.env):
 *   BIRDEYE_API_KEY        — Birdeye Data API key
 *   SUPABASE_URL           — your Supabase project URL
 *   SUPABASE_SERVICE_KEY   — service role key (for writes)
 *   POLL_BATCH_SIZE        — wallets per run (default 20)
 *   POLL_STALE_MINUTES     — re-poll after N min stale (default 10)
 */
import { createClient } from "@supabase/supabase-js";
import * as dotenv from "dotenv";
import * as path from "path";

// Load worker/.env first, fall back to project root .env.local
dotenv.config({ path: path.join(__dirname, ".env") });
dotenv.config({ path: path.join(__dirname, "..", ".env.local") });

const BIRDEYE_API_KEY = process.env.BIRDEYE_API_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const BATCH = parseInt(process.env.POLL_BATCH_SIZE || "20");
const STALE_MINUTES = parseInt(process.env.POLL_STALE_MINUTES || "10");
const DELAY_MS = 1000; // 1 req/s — well under Birdeye trader endpoint rate limit (was 400ms, hitting 429s)
const CHAIN = process.env.CHAIN || "solana";

if (!BIRDEYE_API_KEY) {
  console.error("[poll-wallets] BIRDEYE_API_KEY not set in worker/.env");
  process.exit(1);
}
if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  console.error("[poll-wallets] SUPABASE_URL or SUPABASE_SERVICE_KEY not set");
  process.exit(1);
}

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: { persistSession: false }
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type RawSwap = {
  txHash: string;
  blockUnixTime: number;
  side: "buy" | "sell";
  tokenAddress: string;
  tokenSymbol?: string;
  amount: number;
  priceUsd?: number;
  volumeUsd?: number;
};

/**
 * Fetch wallet trade history from Birdeye trader/txs endpoint.
 * Returns swaps within the last N seconds.
 */
async function birdeyeWalletTrades(
  wallet: string,
  opts: { limit?: number; after_time?: number } = {}
): Promise<RawSwap[]> {
  const url = new URL("https://public-api.birdeye.so/trader/txs/seek_by_time");
  url.searchParams.set("address", wallet);
  url.searchParams.set("limit", String(opts.limit ?? 100));
  url.searchParams.set("offset", "0");
  url.searchParams.set("before_time", String(Math.floor(Date.now() / 1000)));

  const res = await fetch(url.toString(), {
    headers: {
      "x-api-key": BIRDEYE_API_KEY!,
      "x-chain": CHAIN,
      accept: "application/json"
    }
  });

  if (!res.ok) {
    throw new Error(`Birdeye ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const json = (await res.json()) as { data: { items: any[] } };
  const items = json.data?.items ?? [];

  // Map raw Birdeye swap format to our internal RawSwap shape.
  // Filter to swaps after `after_time` (seconds), if provided.
  const after = opts.after_time ?? 0;
  const swaps: RawSwap[] = [];
  for (const t of items) {
    const blockTime = t.block_unix_time ?? t.blockUnixTime;
    if (!blockTime || blockTime < after) continue;
    // Each "trade" has from/to tokens — we record a swap for each non-stable side.
    const fromIsQuote = isQuoteToken(t.from?.symbol);
    const toIsQuote = isQuoteToken(t.to?.symbol);
    if (fromIsQuote && !toIsQuote) {
      // Bought t.to with t.from (quote)
      swaps.push({
        txHash: t.tx_hash,
        blockUnixTime: blockTime,
        side: "buy",
        tokenAddress: t.to.address,
        tokenSymbol: t.to.symbol,
        amount: t.to.ui_amount ?? 0,
        priceUsd: t.to.price ?? undefined,
        volumeUsd: t.volume_usd ?? undefined
      });
    } else if (!fromIsQuote && toIsQuote) {
      // Sold t.from for t.to (quote)
      swaps.push({
        txHash: t.tx_hash,
        blockUnixTime: blockTime,
        side: "sell",
        tokenAddress: t.from.address,
        tokenSymbol: t.from.symbol,
        amount: t.from.ui_amount ?? 0,
        priceUsd: t.from.price ?? undefined,
        volumeUsd: t.volume_usd ?? undefined
      });
    }
    // skip swaps where both/neither are quote tokens
  }
  return swaps;
}

const QUOTE_TOKENS = new Set([
  "SOL",
  "WSOL",
  "USDC",
  "USDT",
  "USDP",
  "USDH",
  "PYUSD",
  "EURC"
]);
function isQuoteToken(sym?: string): boolean {
  if (!sym) return false;
  return QUOTE_TOKENS.has(sym.toUpperCase());
}

/** Compute realized PnL + win rate from an ordered list of swaps. */
function computePnL(swaps: RawSwap[]): { realizedUsd: number; winRate: number; totalTrades: number } {
  // Naive token-position tracking: sum sells - buys per token, weighted by volume_usd
  const positions = new Map<string, { spent: number; received: number; trades: number }>();
  for (const s of swaps) {
    const p = positions.get(s.tokenAddress) || { spent: 0, received: 0, trades: 0 };
    if (s.side === "buy") p.spent += s.volumeUsd || 0;
    else p.received += s.volumeUsd || 0;
    p.trades += 1;
    positions.set(s.tokenAddress, p);
  }
  let realized = 0;
  let wins = 0;
  let total = 0;
  for (const [, p] of positions) {
    if (p.trades < 2) continue; // need at least 1 buy + 1 sell to realize
    const pnl = p.received - p.spent;
    realized += pnl;
    if (pnl > 0) wins++;
    total++;
  }
  return {
    realizedUsd: realized,
    winRate: total > 0 ? wins / total : 0,
    totalTrades: swaps.length
  };
}

async function main() {
  const startTime = Date.now();
  console.log(`[poll-wallets] starting · batch=${BATCH} · stale>${STALE_MINUTES}min`);

  const staleCutoff = new Date(Date.now() - STALE_MINUTES * 60 * 1000).toISOString();

  // Priority 1: top-labeled wallets that are stale
  const { data: priority } = await sb
    .from("wallets")
    .select("address, last_polled_at, rank, label")
    .in("label", ["PROVEN_ALPHA", "ELITE", "STRONG"])
    .or(`last_polled_at.is.null,last_polled_at.lt.${staleCutoff}`)
    .order("last_polled_at", { ascending: true, nullsFirst: true })
    .limit(BATCH);

  // Priority 2: oldest-polled wallets to fill remaining slots
  const remaining = BATCH - (priority?.length || 0);
  const priorityAddrs = (priority || []).map((w: any) => w.address);
  const { data: rest } =
    remaining > 0
      ? await sb
          .from("wallets")
          .select("address, last_polled_at, rank, label")
          .not(
            "address",
            "in",
            `(${priorityAddrs.length ? priorityAddrs.map((a: string) => `"${a}"`).join(",") : '""'})`
          )
          .or(`last_polled_at.is.null,last_polled_at.lt.${staleCutoff}`)
          .order("last_polled_at", { ascending: true, nullsFirst: true })
          .limit(remaining)
      : { data: [] };

  const wallets = [...(priority || []), ...(rest || [])];
  if (!wallets.length) {
    console.log("[poll-wallets] all wallets fresh — nothing to poll");
    return;
  }

  const since = Math.floor((Date.now() - 30 * 24 * 60 * 60 * 1000) / 1000);
  let polled = 0;
  let inserted = 0;
  let errors = 0;

  for (let i = 0; i < wallets.length; i++) {
    const w: any = wallets[i];
    if (i > 0) await sleep(DELAY_MS);
    try {
      const trades = await birdeyeWalletTrades(w.address, { limit: 100, after_time: since });

      if (trades.length) {
        const rows = trades.map((t) => ({
          wallet: w.address,
          tx_hash: t.txHash,
          block_time: new Date(t.blockUnixTime * 1000).toISOString(),
          side: t.side,
          token_address: t.tokenAddress,
          token_symbol: t.tokenSymbol || null,
          amount: t.amount,
          price_usd: t.priceUsd ?? null,
          volume_usd: t.volumeUsd ?? null
        }));
        const { error } = await sb
          .from("trades")
          .upsert(rows, { onConflict: "wallet,tx_hash,token_address,side" });
        if (!error) inserted += rows.length;
      }

      const stats = computePnL(trades);
      await sb
        .from("wallets")
        .update({
          pnl_30d_usd: Math.round(stats.realizedUsd * 100) / 100,
          win_rate: Math.round(stats.winRate * 1000) / 1000,
          trades_30d: stats.totalTrades,
          last_polled_at: new Date().toISOString()
        })
        .eq("address", w.address);

      polled++;
      console.log(`  ✓ ${w.address.slice(0, 8)}... trades=${trades.length} pnl=$${stats.realizedUsd.toFixed(0)}`);
    } catch (e: any) {
      errors++;
      console.error(`  ✗ ${w.address.slice(0, 8)}... ${e.message}`);
    }
  }

  // Recompute global rank
  const { data: all } = await sb
    .from("wallets")
    .select("address, pnl_30d_usd")
    .order("pnl_30d_usd", { ascending: false });

  if (all) {
    const updates = all.map((row, i) => ({ address: row.address, rank: i + 1 }));
    for (let i = 0; i < updates.length; i += 100) {
      await sb.from("wallets").upsert(updates.slice(i, i + 100), { onConflict: "address" });
    }
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`[poll-wallets] done · polled=${polled} · trades_inserted=${inserted} · errors=${errors} · ${elapsed}s`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("[poll-wallets] FATAL:", e);
    process.exit(1);
  });
