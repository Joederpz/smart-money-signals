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
    next: { revalidate: 30 }
  });

  // Auto-retry on rate limit (up to 2x with exponential backoff)
  if (res.status === 429 && attempt < 2) {
    const wait = 2000 * Math.pow(2, attempt);
    await sleepMs(wait);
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

    items.push({
      txHash: s.tx_hash,
      blockUnixTime: s.block_unix_time,
      side,
      tokenAddress: asset.address,
      tokenSymbol: asset.symbol,
      amount: Math.abs(asset.ui_change_amount || asset.ui_amount || 0),
      priceUsd: asset.price,
      volumeUsd: s.volume_usd
    });
  }
  return { items };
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
