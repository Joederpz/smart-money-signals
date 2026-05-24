// Type shims for OPTIONAL dependencies. The bot only loads these when
// LIVE=true; users running in simulation mode don't need them installed.
// These declarations let the package typecheck without forcing those deps.
declare module "@solana/web3.js" {
  export const Keypair: any;
  export const Connection: any;
  export const PublicKey: any;
  export const VersionedTransaction: any;
}
declare module "bs58" {
  const bs58: { decode(s: string): Uint8Array; encode(b: Uint8Array): string };
  export default bs58;
}

declare module "dotenv/config" {}

// @smartmoney/sdk is a workspace sibling — resolved at install time via the
// `dependencies` declaration in package.json. This shim keeps TS happy when
// typechecking inside the monorepo before the SDK is built/linked.
declare module "@smartmoney/sdk" {
  export type SignalKind = "buy" | "sell" | "stealth" | "graduation" | "bleed" | "elite";
  export interface Signal {
    id: number;
    token: { symbol: string; name: string | null; address: string };
    kind: SignalKind;
    score: number;
    detected_at: string;
    cluster: { buyer_count: number; combined_volume_usd: number | null };
    price: { at_signal: number | null; now: number | null };
    performance: {
      pnl_now_pct: number | null;
      pnl_1h_pct: number | null;
      pnl_6h_pct: number | null;
      pnl_24h_pct: number | null;
      peak_pct: number | null;
    };
    meta: Record<string, unknown>;
    url: string;
  }
  export class SmartMoney {
    constructor(options?: { baseUrl?: string; fetch?: typeof fetch; userAgent?: string });
    signals: {
      list(params?: {
        limit?: number;
        offset?: number;
        kind?: SignalKind;
        minScore?: number;
        since?: string | Date;
        token?: string;
      }): Promise<{ ok: boolean; data: Signal[]; pagination: any; ratelimit: any }>;
    };
    stats(opts?: { days?: number }): Promise<any>;
    backtest(params?: any): Promise<any>;
    health(): Promise<any>;
  }
}
