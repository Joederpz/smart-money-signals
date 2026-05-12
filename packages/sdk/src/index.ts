/**
 * @smartmoney/sdk — Official TypeScript client for the Smart Money Signals API.
 *
 *   import { SmartMoney } from "@smartmoney/sdk";
 *   const sms = new SmartMoney();
 *   const { data } = await sms.signals.list({ kind: "stealth", limit: 10 });
 *
 * Zero runtime dependencies — works in Node 18+, browsers, Deno, and edge runtimes.
 */
import {
  BacktestParams,
  BacktestResponse,
  Signal,
  SignalListParams,
  SignalListResponse,
  SmartMoneyClientOptions,
  SmartMoneyError,
  StatsResponse
} from "./types";

export * from "./types";

const DEFAULT_BASE_URL = "https://smart-money-sol.vercel.app";

export class SmartMoney {
  private baseUrl: string;
  private fetchImpl: typeof fetch;
  private userAgent: string | undefined;

  constructor(options: SmartMoneyClientOptions = {}) {
    this.baseUrl = (options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = options.fetch || (globalThis.fetch as typeof fetch);
    this.userAgent = options.userAgent;

    if (!this.fetchImpl) {
      throw new Error(
        "@smartmoney/sdk: no fetch implementation available. " +
          "Pass `fetch` in client options (e.g. node-fetch) or upgrade to Node 18+."
      );
    }
  }

  /** Signal-related operations (list, get-by-id). */
  signals = {
    /**
     * List recent signals, newest first.
     */
    list: async (params: SignalListParams = {}): Promise<SignalListResponse> => {
      const qs = new URLSearchParams();
      if (params.limit != null) qs.set("limit", String(params.limit));
      if (params.offset != null) qs.set("offset", String(params.offset));
      if (params.kind) qs.set("kind", params.kind);
      if (params.minScore != null) qs.set("min_score", String(params.minScore));
      if (params.since) {
        const iso = params.since instanceof Date ? params.since.toISOString() : params.since;
        qs.set("since", iso);
      }
      if (params.token) qs.set("token", params.token);

      return this.request<SignalListResponse>(`/api/v1/signals?${qs.toString()}`);
    },

    /**
     * Fetch a single signal by ID. Returns `null` if the signal doesn't exist.
     */
    get: async (id: number | string): Promise<Signal | null> => {
      const { data } = await this.signals.list({ limit: 1 });
      const match = data.find((s) => String(s.id) === String(id));
      if (match) return match;
      // Fall back to a token-address lookup if it looks like one (32-44 chars base58)
      if (typeof id === "string" && id.length >= 32) {
        const { data: byToken } = await this.signals.list({ token: id, limit: 1 });
        return byToken[0] ?? null;
      }
      return null;
    },

    /**
     * Async iterator over signals — pages through all results matching the filter.
     *
     *   for await (const sig of sms.signals.iterate({ kind: "stealth", limit: 50 })) {
     *     console.log(sig.token.symbol, sig.peak_pct);
     *   }
     */
    iterate: async function* (
      this: SmartMoney,
      params: SignalListParams = {}
    ): AsyncGenerator<Signal, void, void> {
      const pageSize = params.limit ?? 50;
      let offset = params.offset ?? 0;
      while (true) {
        const page = await this.signals.list({ ...params, limit: pageSize, offset });
        for (const sig of page.data) yield sig;
        if (!page.pagination.has_more || page.data.length === 0) break;
        offset += pageSize;
      }
    }.bind(this) as (params?: SignalListParams) => AsyncGenerator<Signal, void, void>
  };

  /**
   * Fetch aggregate performance stats for the last N days.
   */
  async stats(opts: { days?: number } = {}): Promise<StatsResponse> {
    const qs = new URLSearchParams();
    if (opts.days != null) qs.set("days", String(opts.days));
    return this.request<StatsResponse>(`/api/v1/stats?${qs.toString()}`);
  }

  /**
   * Replay historical signals as an equal-weight portfolio.
   */
  async backtest(params: BacktestParams = {}): Promise<BacktestResponse> {
    const qs = new URLSearchParams();
    if (params.strategy) qs.set("strategy", params.strategy);
    if (params.days != null) qs.set("days", String(params.days));
    if (params.minScore != null) qs.set("min_score", String(params.minScore));
    if (params.stakeUsd != null) qs.set("stake_usd", String(params.stakeUsd));
    return this.request<BacktestResponse>(`/api/v1/backtest?${qs.toString()}`);
  }

  /**
   * Health check. Returns true if the pipeline is fully operational.
   */
  async health(): Promise<{ ok: boolean; status: string; pipeline: Record<string, unknown> }> {
    return this.request<{ ok: boolean; status: string; pipeline: Record<string, unknown> }>("/api/health");
  }

  /**
   * Low-level GET. Exposed so consumers can hit endpoints not yet wrapped here.
   */
  async request<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
    const url = path.startsWith("http") ? path : `${this.baseUrl}${path}`;
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    if (this.userAgent && !headers.has("User-Agent")) headers.set("User-Agent", this.userAgent);

    const res = await this.fetchImpl(url, { ...init, headers });
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = await res.text().catch(() => null);
    }

    if (!res.ok) {
      const message =
        (body as { error?: string })?.error ||
        `Request to ${path} failed with HTTP ${res.status}`;
      throw new SmartMoneyError(message, res.status, body);
    }
    return body as T;
  }
}

// Convenience default export so `import sms from "@smartmoney/sdk"` works too.
export default SmartMoney;
