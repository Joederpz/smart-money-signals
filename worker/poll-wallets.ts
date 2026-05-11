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
  url.searchParams.set("tx_type", "swap");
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

  // Birdeye returns swaps with `base` and `quote` legs (NOT `from`/`to`).
  // Each leg has `type_swap: "from" | "to"` indicating direction.
  // We pick the non-quote-token leg as the "asset" and infer side from its
  // direction: type_swap === "to" → wallet received it → buy.
  // Matches lib/birdeye.ts walletTradeHistory parser.
  const after = opts.after_time ?? 0;
  const swaps: RawSwap[] = [];
  for (const s of items) {
    if (!s?.base || !s?.quote || !s.block_unix_time) continue;
    if (s.block_unix_time < after) continue;

    const baseIsQuoteToken = QUOTE_TOKEN_ADDRS.has(s.base.address);
    const quoteIsQuoteToken = QUOTE_TOKEN_ADDRS.has(s.quote.address);
    let asset: any;
    if (baseIsQuoteToken && !quoteIsQuoteToken) asset = s.quote;
    else if (quoteIsQuoteToken && !baseIsQuoteToken) asset = s.base;
    else asset = s.quote; // both stable or both asset; default to quote

    const side: "buy" | "sell" = asset.type_swap === "to" ? "buy" : "sell";
    const amount = Math.abs(asset.ui_change_amount ?? asset.ui_amount ?? 0);
    const priceUsd: number | undefined = asset.price ?? undefined;

    // volume_usd is null on free tier — compute fallbacks
    let volumeUsd: number = s.volume_usd || 0;
    if (!volumeUsd && amount && priceUsd) volumeUsd = amount * priceUsd;
    if (!volumeUsd) {
      const quoteLeg = QUOTE_TOKEN_ADDRS.has(s.quote.address) ? s.quote : s.base;
      const quoteAmt = Math.abs(quoteLeg.ui_change_amount ?? quoteLeg.ui_amount ?? 0);
      if (quoteAmt && quoteLeg.price) volumeUsd = quoteAmt * quoteLeg.price;
    }

    if (!volumeUsd && !amount) continue; // skip truly empty rows

    swaps.push({
      txHash: s.tx_hash,
      blockUnixTime: s.block_unix_time,
      side,
      tokenAddress: asset.address,
      tokenSymbol: asset.symbol,
      amount,
      priceUsd,
      volumeUsd: volumeUsd || undefined
    });
  }
  return swaps;
}

const QUOTE_TOKEN_ADDRS = new Set([
  "So11111111111111111111111111111111111111112", // SOL/wSOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"  // USDT
]);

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
