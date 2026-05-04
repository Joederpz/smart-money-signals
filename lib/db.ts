/**
 * Supabase client. Two flavors:
 *   - public anon client (browser/server reads of public data)
 *   - service-role client (cron writes; NEVER ship to client)
 */
import { createClient, SupabaseClient } from "@supabase/supabase-js";

let _public: SupabaseClient | null = null;
let _admin: SupabaseClient | null = null;

export function isConfigured(): boolean {
  return !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

export function publicClient(): SupabaseClient | null {
  if (_public) return _public;
  if (!isConfigured()) return null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  _public = createClient(url, key, { auth: { persistSession: false } });
  return _public;
}

export function adminClient(): SupabaseClient {
  if (_admin) return _admin;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  if (!url || !key) throw new Error("Supabase admin env not set");
  _admin = createClient(url, key, { auth: { persistSession: false } });
  return _admin;
}

// ---- Domain types matching schema.sql ----

export type Wallet = {
  address: string;
  label: string | null;
  pnl_30d_usd: number;
  win_rate: number;
  trades_30d: number;
  rank: number | null;
  last_polled_at: string | null;
  created_at: string;
};

export type Trade = {
  id: number;
  wallet: string;
  tx_hash: string;
  block_time: string;
  side: "buy" | "sell";
  token_address: string;
  token_symbol: string | null;
  amount: number;
  price_usd: number | null;
  volume_usd: number | null;
};

export type Signal = {
  id: number;
  token_address: string;
  token_symbol: string | null;
  token_name: string | null;
  detected_at: string;
  score: number;
  buyers: string[]; // wallet addresses
  buyer_count: number;
  combined_volume_usd: number;
  price_at_signal: number | null;
  price_now: number | null;
  pnl_pct: number | null;
  meta: Record<string, unknown> | null;
};
