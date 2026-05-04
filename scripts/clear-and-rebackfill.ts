import { config } from "dotenv";
config({ path: ".env.local" });

async function main() {
  const { adminClient } = await import("../lib/db");
  const sb = adminClient();
  const { count } = await sb.from("signals").delete({ count: "exact" }).gt("id", 0);
  console.log(`Cleared ${count} old signals`);

  process.env.SIGNAL_WINDOW_MIN = "43200";
  process.env.SIGNAL_MIN_SCORE = "10";
  process.env.SIGNAL_MIN_LIQUIDITY = "1000";

  const { detectSignals, persistSignals } = await import("../lib/signals");
  const candidates = await detectSignals();
  console.log(`Re-detected ${candidates.length} candidates`);
  const ids = await persistSignals(candidates);
  console.log(`Persisted ${ids.length} quality signals`);
}
main();
