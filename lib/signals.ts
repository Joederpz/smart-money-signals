/**
 * Signal detection. Runs over recent trades to find tokens being
 * accumulated by multiple top-ranked wallets in a short time window.
 *
 * Score formula (capped 0-100):
 *   buyer_weight   = sum( 1 / sqrt(rank) )   for unique buyers
 *   volume_weight  = log10(1 + combined_volume_usd) / 5
 *   recency_weight = 1 / (1 + minutes_since_first_buy / 30)
 *   score          = clamp( 25 * buyer_weight + 25 * volume_weight + 50 * recency_weight, 0, 100 )
 */
import { adminClient } from "./db";
import { safeTokenOverview, tokenHolders, tokenPrice } from "./birdeye";

export type SignalCandidate = {
  token_address: string;
  token_symbol: string | null;
  token_name: string | null;
  buyers: string[];
  buyer_count: number;
  combined_volume_usd: number;
  first_buy_time: Date;
  buyer_ranks: number[];
};

const WINDOW_MINUTES = parseInt(process.env.SIGNAL_WINDOW_MIN || "60");
const MIN_BUYERS = parseInt(process.env.SIGNAL_MIN_BUYERS || "2");

/**
 * Tokens we never emit signals for — these are "money tokens" (stables, LSTs,
 * wrappers) where smart-money buys are routine flow, not alpha.
 */
const EXCLUDED_TOKENS = new Set<string>([
  "So11111111111111111111111111111111111111112", // SOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D", // jlUSDC (Jupiter Lend)
  "USD1ttGY1N17NEEHLmTUfTyk13o4VFi8TqTxStR9aLJ", // USD1 (placeholder)
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // jitoSOL
  "jlsolaceyzjzbqfdMzZmKHzvSHk2NKQ4TttsWkSeKeZ", // jlSOL (placeholder)
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", // bSOL
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", // ETH (Wormhole)
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh"  // wBTC
]);

/** Heuristic: skip tokens whose symbol screams "money" (USD*, *USD, *SOL, etc.) */
function isLikelyQuoteToken(symbol: string | null | undefined): boolean {
  if (!symbol) return false;
  const s = symbol.toUpperCase();
  if (s.includes("USD")) return true;
  if (s === "SOL" || s === "WSOL") return true;
  if (s.endsWith("SOL") && s.length <= 6) return true; // mSOL, jSOL, bSOL, etc.
  if (s === "WETH" || s === "WBTC" || s === "ETH" || s === "BTC") return true;
  return false;
}

export async function detectSignals(side: "buy" | "sell" = "buy"): Promise<SignalCandidate[]> {
  const sb = adminClient();
  const since = new Date(Date.now() - WINDOW_MINUTES * 60 * 1000).toISOString();

  const { data, error } = await sb
    .from("trades")
    .select("wallet, token_address, token_symbol, volume_usd, block_time, wallets!inner(rank, pnl_30d_usd)")
    .eq("side", side)
    .gte("block_time", since)
    .order("block_time", { ascending: true });

  if (error) throw error;
  if (!data) return [];

  type Row = {
    wallet: string;
    token_address: string;
    token_symbol: string | null;
    volume_usd: number | null;
    block_time: string;
    wallets: { rank: number | null; pnl_30d_usd: number | null };
  };

  const byToken = new Map<string, Row[]>();
  for (const r of data as unknown as Row[]) {
    const arr = byToken.get(r.token_address) || [];
    arr.push(r);
    byToken.set(r.token_address, arr);
  }

  const candidates: SignalCandidate[] = [];
  for (const [token, rows] of byToken) {
    if (EXCLUDED_TOKENS.has(token)) continue;
    if (isLikelyQuoteToken(rows[0].token_symbol)) continue;
    const buyers = Array.from(new Set(rows.map((r) => r.wallet)));
    if (buyers.length < MIN_BUYERS) continue;
    const combined_volume_usd = rows.reduce((s, r) => s + (r.volume_usd || 0), 0);
    const first_buy_time = new Date(rows[0].block_time);
    const buyer_ranks = buyers.map((w) => {
      const row = rows.find((r) => r.wallet === w);
      return row?.wallets.rank || 9999;
    });
    candidates.push({
      token_address: token,
      token_symbol: rows[0].token_symbol,
      token_name: null,
      buyers,
      buyer_count: buyers.length,
      combined_volume_usd,
      first_buy_time,
      buyer_ranks
    });
  }

  return candidates;
}

export function scoreSignal(c: SignalCandidate): number {
  const buyerWeight = c.buyer_ranks.reduce((s, r) => s + 1 / Math.sqrt(Math.max(1, r)), 0);
  const volumeWeight = Math.log10(1 + c.combined_volume_usd) / 5;
  const minsSince = (Date.now() - c.first_buy_time.getTime()) / 60000;
  const recencyWeight = 1 / (1 + minsSince / 30);
  const raw = 25 * buyerWeight + 25 * volumeWeight + 50 * recencyWeight;
  return Math.max(0, Math.min(100, raw));
}

export async function persistSignals(candidates: SignalCandidate[], side: "buy" | "sell" = "buy") {
  const sb = adminClient();
  const inserted: number[] = [];
  const minScore = parseFloat(process.env.SIGNAL_MIN_SCORE || "20");
  const kind = side;

  for (const c of candidates) {
    const score = scoreSignal(c);
    if (score < minScore) continue;

    // Dedupe: skip if we already emitted a same-kind signal for this token in last hour
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { data: dup } = await sb
      .from("signals")
      .select("id")
      .eq("token_address", c.token_address)
      .eq("kind", kind)
      .gte("detected_at", since)
      .limit(1);
    if (dup && dup.length) continue;

    // Enrich with token meta + holder concentration
    const meta = await safeTokenOverview(c.token_address).catch(() => null);

    // Quality filter: skip dust tokens with negligible liquidity
    const minLiq = parseFloat(process.env.SIGNAL_MIN_LIQUIDITY || "1000");
    if (meta?.liquidity != null && meta.liquidity < minLiq) continue;

    let topHolderPct: number | null = null;
    try {
      const h = await tokenHolders(c.token_address, 10);
      const top = h.items.slice(0, 10).reduce((s, x) => s + (x.uiAmount || 0), 0);
      const total = h.items.reduce((s, x) => s + (x.uiAmount || 0), 0);
      topHolderPct = total > 0 ? (top / total) * 100 : null;
    } catch {}

    const { data, error } = await sb
      .from("signals")
      .insert({
        token_address: c.token_address,
        token_symbol: meta?.symbol || c.token_symbol,
        token_name: meta?.name || c.token_name,
        score,
        kind,
        buyers: c.buyers,
        buyer_count: c.buyer_count,
        combined_volume_usd: c.combined_volume_usd,
        price_at_signal: meta?.price ?? (await tokenPrice(c.token_address).then(p => p.value).catch(() => null)),
        price_now: meta?.price ?? null,
        meta: {
          liquidity: meta?.liquidity,
          marketCap: meta?.marketCap,
          v24hUSD: meta?.v24hUSD,
          priceChange24h: meta?.priceChange24hPercent,
          topHolderPct,
          buyerRanks: c.buyer_ranks
        }
      })
      .select("id")
      .single();
    if (!error && data) inserted.push(data.id);
  }

  return inserted;
}
