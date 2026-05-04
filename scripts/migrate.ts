import { config } from "dotenv";
config({ path: ".env.local" });
import { adminClient } from "../lib/db";

async function main() {
  const sb = adminClient();
  // Use the REST RPC; supabase-js doesn't directly run DDL — but we can fall back to selecting if it exists
  const { error } = await sb.from("subscriptions").select("id").limit(1);
  if (error) {
    console.log("subscriptions table not found — please run this SQL in Supabase SQL editor:");
    console.log("");
    console.log(`create table if not exists subscriptions (
  id bigserial primary key,
  chat_id text not null,
  wallet text not null,
  created_at timestamptz default now(),
  last_alerted_at timestamptz,
  unique (chat_id, wallet)
);
create index if not exists subscriptions_wallet_idx on subscriptions (wallet);
alter table subscriptions enable row level security;`);
    process.exit(1);
  } else {
    console.log("subscriptions table exists — ready");
  }
}
main();
