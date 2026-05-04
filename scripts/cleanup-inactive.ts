import { config } from "dotenv";
config({ path: ".env.local" });
import { adminClient } from "../lib/db";

async function main() {
  const sb = adminClient();
  // Delete wallets that have been polled and returned <5 trades.
  const { count } = await sb
    .from("wallets")
    .delete({ count: "exact" })
    .lt("trades_30d", 5)
    .not("last_polled_at", "is", null);
  console.log("Deleted", count, "low-activity wallets");

  const { count: remaining } = await sb.from("wallets").select("*", { count: "exact", head: true });
  console.log("Remaining wallets:", remaining);
}
main();
