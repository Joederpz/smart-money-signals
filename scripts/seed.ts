/**
 * One-shot: insert seed wallets into Supabase.
 * Run with: npm run seed
 */
import { config } from "dotenv";
config({ path: ".env.local" });
import { adminClient } from "../lib/db";
import { SEED_WALLETS } from "../data/seed-wallets";

async function main() {
  const sb = adminClient();
  const rows = SEED_WALLETS.map((w, i) => ({
    address: w.address,
    label: w.label || null,
    rank: i + 1
  }));
  const { error } = await sb.from("wallets").upsert(rows, { onConflict: "address" });
  if (error) {
    console.error(error);
    process.exit(1);
  }
  console.log(`Seeded ${rows.length} wallets.`);
}
main();
