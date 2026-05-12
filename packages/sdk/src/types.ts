/**
 * Type definitions matching the public Smart Money Signals API contract
 * at https://smart-money-sol.vercel.app/api/v1.
 *
 * These are the stable, versioned shapes. Breaking changes will bump the
 * API path (/api/v2) and the SDK major version.
 */

export type SignalKind = "buy" | "sell" | "stealth" | "graduation" | "bleed" | "elite";

export interface Signal {
  id: number;
  token: {
    symbol: string;
    name: string | null;
    address: string;
  };
  kind: SignalKind;
  score: number;
  detected_at: string; // ISO 8601
  cluster: {
    buyer_count: number;
    combined_volume_usd: number | null;
  };
  price: {
    at_signal: number | null;
    now: number | null;
  };
  performance: {
    pnl_now_pct: number | null;
    pnl_1h_pct: number | null;
    pnl_6h_pct: number | null;
    pnl_24h_pct: number | null;
    peak_pct: number | null;
  };
  meta: {
    liquidity_usd: number | null;
    market_cap_usd: number | null;
    volume_24h_usd: number | null;
    holder_count: number | null;
    stealth_growth_pct: number | null;
  };
  url: string;
}

export interface SignalListParams {
  /** Page size (1-200, default 50). */
  limit?: number;
  /** Pagination offset. */
  offset?: number;
  /** Filter by signal kind. */
  kind?: SignalKind;
  /** Minimum score (0-100). */
  minScore?: number;
  /** Only signals after this ISO timestamp. */
  since?: string | Date;
  /** Only signals for this token mint address. */
  token?: string;
}

export interface SignalListResponse {
  ok: boolean;
  data: Signal[];
  pagination: {
    limit: number;
    offset: number;
    total: number | null;
    has_more: boolean;
  };
  ratelimit: {
    limit: number;
    remaining: number;
    window_seconds: number;
  };
}

export interface StatsResponse {
  ok: boolean;
  period_days: number;
  total_signals: number;
  by_kind: Record<string, number>;
  tracking: {
    with_peak_data: number;
    win_count: number;
    hit_rate_pct: number | null;
    avg_peak_pct: number | null;
    median_peak_pct: number | null;
  };
  best_call: {
    symbol: string;
    kind: string;
    score: number;
    peak_pct: number;
    detected_at: string;
  } | null;
  top_calls: Array<{
    symbol: string;
    kind: string;
    score: number;
    peak_pct: number;
    detected_at: string;
  }>;
}

export type BacktestStrategy = "all" | "cluster" | "elite" | "stealth" | "graduation" | "bleed";

export interface BacktestParams {
  /** Which strategy to replay. Default "all". */
  strategy?: BacktestStrategy;
  /** Lookback window in days (1-90, default 30). */
  days?: number;
  /** Filter to signals scoring at least this value. */
  minScore?: number;
  /** Per-signal stake for the equal-weight simulation, in USD. */
  stakeUsd?: number;
}

export interface BacktestResponse {
  ok: boolean;
  strategy: BacktestStrategy;
  period_days: number;
  min_score: number;
  stake_usd: number;
  total_signals: number;
  tracked_signals: number;
  hit_rate_pct: number | null;
  peak_pct: {
    avg: number | null;
    median: number | null;
    p25: number | null;
    p75: number | null;
    p95: number | null;
    min: number | null;
    max: number | null;
  };
  portfolio: {
    equal_weight_stake_usd: number;
    invested_total_usd: number;
    peak_value_usd: number;
    final_value_usd: number;
    peak_pct: number | null;
    final_pct: number | null;
  };
  distribution: {
    over_100: number;
    "50_to_100": number;
    "10_to_50": number;
    "0_to_10": number;
    neg_0_to_25: number;
    neg_25_to_50: number;
    under_neg_50: number;
  };
  by_kind: Record<string, { count: number; hits: number; avg_peak: number | null }>;
  by_week: Record<string, { count: number; hits: number; avg_peak: number | null }>;
  top_calls: Array<{ id: number; symbol: string; kind: string; score: number; peak_pct: number; detected_at: string }>;
  worst_calls: Array<{ id: number; symbol: string; kind: string; score: number; peak_pct: number; detected_at: string }>;
}

export interface SmartMoneyClientOptions {
  /** Override the base URL (e.g. for staging). Defaults to the production API. */
  baseUrl?: string;
  /** Custom fetch implementation (handy for Node 16 or testing). */
  fetch?: typeof fetch;
  /** Optional User-Agent string to identify your app in our request logs. */
  userAgent?: string;
}

export class SmartMoneyError extends Error {
  status: number;
  body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = "SmartMoneyError";
    this.status = status;
    this.body = body;
  }
}
