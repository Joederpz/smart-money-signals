/**
 * Birdeye Data API client.
 * Docs: https://docs.birdeye.so
 *
 * All endpoints require x-api-key header. Default chain is Solana.
 * We expose just the surface we need: token meta, OHLCV, trending,
 * holder concentration, wallet portfolio, wallet trade history.
 */

const BASE = "https://public-api.birdeye.so";
const CHAIN = process.env.CHAIN || "solana";

function key(): string {
  const k = process.env.BIRDEYE_API_KEY;
  if (!k) throw new Error("BIRDEYE_API_KEY is not set");
  return k;
}

const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Data-cache TTL by endpoint shape. Aggressive caching so Birdeye CU budget
// lasts longer — token meta/OHLCV/security barely move on a 30-min scale,
// and signal pages don't need second-by-second freshness. Trades/wallet
// history are the only paths that need fresh data (they drive detection).
//
// Cache strategy is per-URL via Next.js fetch cache, so the same address +
// params across different page renders share the cached response.
function cacheTtl(path: string): number {
  // Long TTLs are fine for slow-moving data, but OHLCV/holder-count need
  // shorter caches so empty/failed responses recover quickly. A 30-min cache
  // on OHLCV means a failed Birdeye fetch shows "chart pending" for 30 min
  // even after Birdeye recovers — that's UX-breaking.
  if (path.startsWith("/defi/token_overview")) return 600;          // 10 min — holder count + price update reasonably
  if (path.startsWith("/defi/ohlcv")) return 300;                   // 5 min — failed fetches recover within minutes
  if (path.startsWith("/defi/token_trending")) return 600;          // 10 min (trending list is slow-moving)
  if (path.startsWith("/defi/token_security")) return 86400;        // 24 hr (security chars rarely change)
  if (path.startsWith("/defi/v3/token/holder")) return 300;         // 5 min — top-holder concentration; stay fresh
  if (path.startsWith("/defi/price")) return 60;                    // 1 min (hot signal paths)
  if (path.startsWith("/trader/")) return 30;                       // 30 s (wallet trades — drive detection)
  return 120;                                                       // default 2 min
}

async function get<T>(
  path: string,
  params: Record<string, string | number | undefined> = {},
  attempt = 0
): Promise<T> {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  const res = await fetch(url.toString(), {
    headers: {
      "x-api-key": key(),
      "x-chain": CHAIN,
      accept: "application/json"
    },
    next: { revalidate: cacheTtl(path) }
  });

  // Auto-retry on rate limit — ONE attempt only with short backoff. Multiple
  // retries with exponential backoff (the old 2x with 2s+4s waits) only
  // helped for transient 429 spikes. In steady-state rate limiting (free-tier
  // per-minute cap hit) the retries always fail too and cost 6+s per call,
  // blowing detect-signals past its 90s maxDuration. One quick retry handles
  // genuine transients; anything beyond that hands off to the caller (which
  // for safeTokenOverview means DexScreener fallback kicks in).
  if (res.status === 429 && attempt < 1) {
    await sleepMs(500);
    return get<T>(path, params, attempt + 1);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Birdeye ${path} ${res.status}: ${body.slice(0, 200)}`);
  }
  const json = (await res.json()) as { success?: boolean; data: T };
  return json.data;
}

// ---- Types (loose; Birdeye returns extra fields we ignore) ----

export type TokenMeta = {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  logoURI?: string;
  price?: number;
  liquidity?: number;
  marketCap?: number;
  v24hUSD?: number;
  priceChange24hPercent?: number;
  holder?: number;       // total holder count (from /defi/token_overview)
};

export type WalletPortfolioItem = {
  address: string;
  symbol: string;
  name?: string;
  decimals: number;
  balance: number;
  uiAmount: number;
  priceUsd?: number;
  valueUsd?: number;
  logoURI?: string;
};

export type WalletTrade = {
  txHash: string;
  blockUnixTime: number;
  side: "buy" | "sell";
  tokenAddress: string;
  tokenSymbol?: string;
  amount: number;
  priceUsd?: number;
  volumeUsd?: number;
};

export type Holder = { owner: string; amount: number; uiAmount: number };

export type TrendingToken = {
  address: string;
  symbol: string;
  name?: string;
  price?: number;
  priceChange24hPercent?: number;
  liquidity?: number;
  rank: number;
  logoURI?: string;
};

// ---- Endpoints ----

export async function tokenOverview(address: string): Promise<TokenMeta> {
  return get<TokenMeta>("/defi/token_overview", { address });
}

export async function tokenPrice(address: string): Promise<{ value: number; updateUnixTime: number }> {
  return get("/defi/price", { address });
}

export async function trendingTokens(limit = 20, offset = 0): Promise<{ tokens: TrendingToken[] }> {
  return get("/defi/token_trending", { sort_by: "rank", sort_type: "asc", limit, offset });
}

export async function ohlcv(address: string, type: "1m" | "5m" | "15m" | "1H" | "4H" | "1D" = "15m", limit = 96) {
  // Returns { items: [{ unixTime, o, h, l, c, v }] }
  return get<{ items: Array<{ unixTime: number; o: number; h: number; l: number; c: number; v: number }> }>(
    "/defi/ohlcv",
    { address, type, limit }
  );
}

export async function tokenHolders(address: string, limit = 20, offset = 0) {
  return get<{ items: Holder[] }>("/defi/v3/token/holder", { address, limit, offset });
}

export async function walletPortfolio(wallet: string) {
  return get<{ wallet: string; totalUsd: number; items: WalletPortfolioItem[] }>(
    "/v1/wallet/token_list",
    { wallet }
  );
}

// Stablecoins / quote tokens we treat as "money" rather than the traded asset.
const QUOTE_TOKENS = new Set([
  "So11111111111111111111111111111111111111112", // SOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"  // USDT
]);

type RawSwapLeg = {
  symbol?: string;
  address: string;
  ui_amount: number;
  ui_change_amount: number;
  type_swap: "from" | "to";
  price?: number;
};
type RawSwap = {
  base: RawSwapLeg;
  quote: RawSwapLeg;
  tx_hash: string;
  block_unix_time: number;
  volume_usd: number;
  owner: string;
};

/**
 * Birdeye returns swaps as base/quote legs (no explicit side). We pick the
 * "asset" leg — the non-stablecoin side — and infer side by whether the wallet
 * received it (buy) or sent it (sell).
 */
export async function walletTradeHistory(
  wallet: string,
  opts: { limit?: number; offset?: number; before_time?: number; after_time?: number } = {}
): Promise<{ items: WalletTrade[] }> {
  const raw = await get<{ items: RawSwap[] }>("/trader/txs/seek_by_time", {
    address: wallet,
    tx_type: "swap",
    limit: opts.limit ?? 100,
    offset: opts.offset ?? 0,
    before_time: opts.before_time,
    after_time: opts.after_time
  });

  const items: WalletTrade[] = [];
  for (const s of raw.items || []) {
    if (!s || !s.base || !s.quote || !s.block_unix_time) continue;

    // Pick the asset leg: prefer the non-quote-token side.
    const baseIsQuoteToken = QUOTE_TOKENS.has(s.base.address);
    const quoteIsQuoteToken = QUOTE_TOKENS.has(s.quote.address);
    let asset: RawSwapLeg;
    if (baseIsQuoteToken && !quoteIsQuoteToken) asset = s.quote;
    else if (quoteIsQuoteToken && !baseIsQuoteToken) asset = s.base;
    else asset = s.quote; // both stable or both asset; default to quote

    // Side from the asset leg's swap direction
    const side: "buy" | "sell" = asset.type_swap === "to" ? "buy" : "sell";

    const amount = Math.abs(asset.ui_change_amount || asset.ui_amount || 0);
    const priceUsd = asset.price;

    // volume_usd is null on free tier — compute from amount × price as fallback,
    // then try the quote leg (SOL/USDC) amount × price as last resort
    let volumeUsd: number = s.volume_usd || 0;
    if (!volumeUsd && amount && priceUsd) {
      volumeUsd = amount * priceUsd;
    }
    if (!volumeUsd) {
      const quoteLeg = QUOTE_TOKENS.has(s.quote.address) ? s.quote : s.base;
      const quoteAmt = Math.abs(quoteLeg.ui_change_amount || quoteLeg.ui_amount || 0);
      if (quoteAmt && quoteLeg.price) volumeUsd = quoteAmt * quoteLeg.price;
    }

    if (!volumeUsd && !amount) continue; // skip truly empty rows

    items.push({
      txHash: s.tx_hash,
      blockUnixTime: s.block_unix_time,
      side,
      tokenAddress: asset.address,
      tokenSymbol: asset.symbol,
      amount,
      priceUsd,
      volumeUsd
    });
  }
  return { items };
}

/**
 * Helius Enhanced Transaction API — alternative to Birdeye /trader/txs
 * for wallet swap history. Free tier: 1M credits/month (vs Birdeye's compute-unit cap).
 * Falls back to Birdeye automatically if HELIUS_API_KEY is not set.
 *
 * Docs: https://docs.helius.dev/enhanced-transactions-api/parsed-transaction-history
 */
const HELIUS_BASE = "https://api.helius.xyz/v0";

const SOLANA_QUOTE_MINTS = new Set([
  "So11111111111111111111111111111111111111112", // SOL/wSOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // jitoSOL
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", // bSOL
]);

export async function walletTradeHistoryHelius(
  wallet: string,
  opts: { limit?: number; before?: string; after_time?: number } = {}
): Promise<{ items: WalletTrade[] }> {
  const heliusKey = process.env.HELIUS_API_KEY;
  if (!heliusKey) throw new Error("HELIUS_API_KEY not set");

  const url = new URL(`${HELIUS_BASE}/addresses/${wallet}/transactions`);
  url.searchParams.set("api-key", heliusKey);
  url.searchParams.set("type", "SWAP");
  url.searchParams.set("limit", String(Math.min(opts.limit ?? 100, 100)));
  if (opts.before) url.searchParams.set("before", opts.before);

  const res = await fetch(url.toString(), { next: { revalidate: 0 } });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Helius /addresses/${wallet}/transactions ${res.status}: ${body.slice(0, 200)}`);
  }

  const txs: any[] = await res.json();
  const items: WalletTrade[] = [];

  for (const tx of txs || []) {
    if (!tx || tx.type !== "SWAP") continue;
    if (opts.after_time && tx.timestamp < opts.after_time) continue;

    const transfers: any[] = tx.tokenTransfers || [];
    // Find the non-quote token being swapped
    const assetTransfer = transfers.find((t: any) => !SOLANA_QUOTE_MINTS.has(t.mint));
    if (!assetTransfer) continue;

    const tokenAddress: string = assetTransfer.mint;
    const tokenSymbol: string | null = null; // Helius doesn't return symbol inline

    // Side: if asset flows TO wallet → buy, FROM wallet → sell
    const side: "buy" | "sell" = assetTransfer.toUserAccount === wallet ? "buy" : "sell";

    // Volume: SOL native transfer value, or USDC/USDT token transfer
    let volumeUsd = 0;
    for (const t of transfers) {
      if (!SOLANA_QUOTE_MINTS.has(t.mint)) continue;
      const tokenAmt = t.tokenAmount || 0;
      // USDC/USDT: 1:1 USD; SOL: approximate via nativeTransfers
      if (t.mint === "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" ||
          t.mint === "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB") {
        volumeUsd = tokenAmt; // USDC/USDT is already USD
      }
    }
    // Fallback: SOL native transfers (rough estimate at $150/SOL — better than nothing)
    if (!volumeUsd && tx.nativeTransfers?.length) {
      const lamports = tx.nativeTransfers.reduce((s: number, t: any) => {
        if (side === "buy" && t.fromUserAccount === wallet) return s + (t.amount || 0);
        if (side === "sell" && t.toUserAccount === wallet) return s + (t.amount || 0);
        return s;
      }, 0);
      if (lamports) {
        // Use a conservative SOL price estimate; actual price pulled separately
        const solAmt = lamports / 1e9;
        const solPriceEst = 150; // rough fallback; real price fetched during signal enrichment
        volumeUsd = solAmt * solPriceEst;
      }
    }

    const amount = Math.abs(assetTransfer.tokenAmount || 0);
    if (!amount && !volumeUsd) continue;

    items.push({
      txHash: tx.signature,
      blockUnixTime: tx.timestamp,
      side,
      tokenAddress,
      tokenSymbol: tokenSymbol ?? undefined,
      amount,
      priceUsd: amount && volumeUsd ? volumeUsd / amount : undefined,
      volumeUsd: volumeUsd || undefined,
    });
  }

  return { items };
}

/**
 * Unified wallet trade history: tries Helius first (cheaper), falls back to Birdeye.
 */
export async function walletTradeHistoryBest(
  wallet: string,
  opts: { limit?: number; after_time?: number } = {}
): Promise<{ items: WalletTrade[]; source: "helius" | "birdeye" }> {
  if (process.env.HELIUS_API_KEY) {
    try {
      const result = await walletTradeHistoryHelius(wallet, opts);
      return { ...result, source: "helius" };
    } catch (e: any) {
      console.warn(`[walletTradeHistoryBest] Helius failed for ${wallet.slice(0, 8)}: ${e.message} — falling back to Birdeye`);
    }
  }
  const result = await walletTradeHistory(wallet, opts);
  return { ...result, source: "birdeye" };
}

/**
 * Live holder count with multi-source fallback.
 *
 * Birdeye's `holder` field on /defi/token_overview is the primary source,
 * but for brand-new pump.fun mints Birdeye doesn't index for hours-to-days.
 * Helius RPC `getTokenLargestAccounts` returns top-20 accounts immediately
 * — counting non-zero ones is a usable holder proxy in the stealth window.
 *
 * Returns null only if BOTH sources fail.
 */
export async function liveHolderCount(address: string): Promise<number | null> {
  // Try Birdeye first (more accurate when available — full holder count)
  try {
    const meta = await tokenOverview(address);
    if (typeof meta?.holder === "number" && meta.holder > 0) return meta.holder;
  } catch {}

  // Helius fallback — works on freshly-minted pump.fun tokens Birdeye misses.
  // Use Helius DAS getTokenAccounts (up to 1000 holders/page) NOT
  // getTokenLargestAccounts (capped at 20 — would always read "20" once a token
  // crosses 20 holders, breaking growth-detection arithmetic).
  const heliusKey = process.env.HELIUS_API_KEY;
  if (!heliusKey) return null;
  try {
    const res = await fetch(`https://mainnet.helius-rpc.com/?api-key=${heliusKey}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      next: { revalidate: 60 },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTokenAccounts",
        params: { mint: address, limit: 1000, page: 1 }
      })
    });
    if (!res.ok) return null;
    const j = await res.json();
    const items: any[] = j?.result?.token_accounts || [];
    const nonZero = items.filter((a) => parseFloat(a.amount || "0") > 0).length;
    return nonZero || null;
  } catch {
    return null;
  }
}

// Convenience: best-effort fallbacks across API versions
export async function safeTokenOverview(address: string): Promise<TokenMeta | null> {
  try {
    return await tokenOverview(address);
  } catch {
    try {
      const p = await tokenPrice(address);
      return { address, symbol: address.slice(0, 4), name: address.slice(0, 8), decimals: 6, price: p.value };
    } catch {
      return null;
    }
  }
}

// ---- Additional Birdeye endpoints ----

export type TokenSecurity = {
  mintAuthority: string | null;
  freezeAuthority: string | null;
  isToken2022?: boolean;
  mutableMetadata?: boolean;
  transferFeeEnable?: boolean | null;
  transferFeeData?: { newerTransferFee?: { transferFeeBasisPoints?: number } } | null;
  top10HolderPercent?: number;
  top10UserPercent?: number;
  creatorAddress?: string | null;
  creatorBalance?: number;
  creationTx?: string;
  creationTime?: number;
  ownerAddress?: string | null;
};

export async function tokenSecurity(address: string): Promise<TokenSecurity> {
  return get<TokenSecurity>("/defi/token_security", { address });
}

export type MarketInfo = {
  address: string;
  name: string;
  source: string;
  base: { address: string; symbol?: string; decimals?: number };
  quote: { address: string; symbol?: string; decimals?: number };
  liquidity?: number;
  price?: number;
  trade24h?: number;
  trade24hChangePercent?: number;
  volume24h?: number;
  volume24hChangePercent?: number;
};

export async function tokenMarkets(
  address: string,
  limit = 5
): Promise<{ items: MarketInfo[] }> {
  return get<{ items: MarketInfo[] }>("/defi/v2/markets", { address, limit, sort_by: "liquidity", sort_type: "desc" });
}

export type TradeItem = {
  txHash: string;
  blockUnixTime: number;
  side: "buy" | "sell";
  price: number;
  priceNative?: number;
  volumeUsd: number;
  from: { address: string; symbol?: string; decimals?: number; amount?: number; uiAmount?: number };
  to: { address: string; symbol?: string; decimals?: number; amount?: number; uiAmount?: number };
  source?: string;
};

export async function tokenTrades(
  address: string,
  limit = 20
): Promise<{ items: TradeItem[] }> {
  return get<{ items: TradeItem[] }>("/defi/v3/token/trade", { address, limit, sort_type: "desc" });
}

export async function multipleTokenPrices(
  addresses: string[]
): Promise<Record<string, { value: number; updateUnixTime?: number; liquidity?: number }>> {
  if (!addresses.length) return {};
  const list = addresses.slice(0, 100).join(","); // max 100
  return get<Record<string, { value: number; updateUnixTime?: number; liquidity?: number }>>(
    "/defi/multi_price",
    { list_address: list }
  );
}

export type TopTrader = {
  address: string;
  pnl?: number;
  PnL?: number;
  winRate?: number;
  tradeCount?: number;
  numTrade?: number;
  volumeBuy?: number;
  volumeSell?: number;
};

export async function topTraders(
  type: "today" | "yesterday" | "weekly" | "monthly" = "today",
  sortBy: "PnL" | "volume" = "PnL",
  limit = 10  // Birdeye free tier: max 10 per call
): Promise<{ items: TopTrader[] }> {
  // Free tier caps at 10 — fetch in pages if more needed
  const cap = Math.min(limit, 10);
  const res = await get<{ items: TopTrader[] }>(
    "/trader/gainers-losers",
    { type, sort_by: sortBy, sort_type: "desc", offset: 0, limit: cap }
  );
  return res;
}

export type NewToken = {
  address: string;
  symbol?: string;
  name?: string;
  decimals?: number;
  createdTime?: number;
  liquidity?: number;
  price?: number;
  marketCap?: number;
};

export async function newTokens(
  limit = 20,
  minLiquidity = 1000
): Promise<{ items: NewToken[] }> {
  return get<{ items: NewToken[] }>("/defi/v3/token/new_listing", {
    limit,
    min_liquidity: minLiquidity,
    time_to: Math.floor(Date.now() / 1000),
    time_from: Math.floor(Date.now() / 1000) - 24 * 60 * 60
  });
}
