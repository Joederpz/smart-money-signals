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
