-- Run this in the Supabase SQL editor once.
-- Tables, indexes, and RLS policies for Smart Money Signals.

create table if not exists wallets (
  address text primary key,
  label text,
  pnl_30d_usd numeric default 0,
  win_rate numeric default 0,
  trades_30d int default 0,
  rank int,
  last_polled_at timestamptz,
  created_at timestamptz default now()
);
create index if not exists wallets_rank_idx on wallets (rank nulls last);
create index if not exists wallets_pnl_idx on wallets (pnl_30d_usd desc);

create table if not exists trades (
  id bigserial primary key,
  wallet text references wallets(address) on delete cascade,
  tx_hash text not null,
  block_time timestamptz not null,
  side text check (side in ('buy','sell')) not null,
  token_address text not null,
  token_symbol text,
  amount numeric,
  price_usd numeric,
  volume_usd numeric,
  unique (wallet, tx_hash, token_address, side)
);
create index if not exists trades_wallet_time_idx on trades (wallet, block_time desc);
create index if not exists trades_token_time_idx on trades (token_address, block_time desc);

create table if not exists signals (
  id bigserial primary key,
  token_address text not null,
  token_symbol text,
  token_name text,
  detected_at timestamptz default now(),
  score numeric not null,
  buyers text[] not null,
  buyer_count int not null,
  combined_volume_usd numeric not null default 0,
  price_at_signal numeric,
  price_now numeric,
  pnl_pct numeric,
  kind text not null default 'buy' check (kind in ('buy','sell')),
  meta jsonb
);
-- Migration for existing tables: add kind if missing
alter table signals add column if not exists kind text not null default 'buy';
-- Performance snapshots (run this migration in Supabase SQL editor)
alter table signals add column if not exists price_1h numeric;
alter table signals add column if not exists price_6h numeric;
alter table signals add column if not exists price_24h numeric;
alter table signals add column if not exists pnl_1h_pct numeric;
alter table signals add column if not exists pnl_6h_pct numeric;
alter table signals add column if not exists pnl_24h_pct numeric;
alter table signals add column if not exists snapshot_1h_at timestamptz;
alter table signals add column if not exists snapshot_6h_at timestamptz;
alter table signals add column if not exists snapshot_24h_at timestamptz;
create index if not exists signals_detected_idx on signals (detected_at desc);
create index if not exists signals_token_idx on signals (token_address);
create index if not exists signals_score_idx on signals (score desc);

create table if not exists posts (
  id bigserial primary key,
  signal_id bigint references signals(id) on delete cascade,
  channel text check (channel in ('telegram','x')) not null,
  posted_at timestamptz default now(),
  external_id text
);

-- Tiny KV used for rotating OAuth tokens (X access/refresh).
create table if not exists app_state (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz default now()
);

-- Telegram subscriptions: alert chat_id when wallet buys.
create table if not exists subscriptions (
  id bigserial primary key,
  chat_id text not null,
  wallet text not null,
  created_at timestamptz default now(),
  last_alerted_at timestamptz,
  unique (chat_id, wallet)
);
create index if not exists subscriptions_wallet_idx on subscriptions (wallet);
alter table subscriptions enable row level security;

-- Saved filter alerts: when a signal matches the filter, DM the chat.
create table if not exists alert_rules (
  id bigserial primary key,
  chat_id text not null,
  name text,
  min_score numeric default 0,
  max_risk text default 'risky',  -- 'safe' | 'caution' | 'risky'
  kind text default 'any',         -- 'buy' | 'sell' | 'any'
  min_buyers int default 2,
  created_at timestamptz default now(),
  last_alerted_at timestamptz
);
create index if not exists alert_rules_chat_idx on alert_rules (chat_id);
alter table alert_rules enable row level security;

-- Token watchlist: pinned tokens per chat.
create table if not exists watchlist (
  id bigserial primary key,
  chat_id text not null,
  token_address text not null,
  created_at timestamptz default now(),
  unique (chat_id, token_address)
);
create index if not exists watchlist_chat_idx on watchlist (chat_id);
alter table watchlist enable row level security;

-- Discord webhooks: chat sets a webhook URL, we mirror signals into their server.
create table if not exists discord_hooks (
  id bigserial primary key,
  chat_id text not null,
  webhook_url text not null,
  created_at timestamptz default now(),
  unique (chat_id)
);
alter table discord_hooks enable row level security;

-- Enable RLS but allow public read on signals/wallets for the dashboard.
alter table wallets enable row level security;
alter table trades enable row level security;
alter table signals enable row level security;
alter table posts enable row level security;

drop policy if exists "public read wallets" on wallets;
create policy "public read wallets" on wallets for select using (true);

drop policy if exists "public read signals" on signals;
create policy "public read signals" on signals for select using (true);

drop policy if exists "public read trades" on trades;
create policy "public read trades" on trades for select using (true);
