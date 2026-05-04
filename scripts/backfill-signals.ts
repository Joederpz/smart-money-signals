/**
 * One-shot: detect signals over a wider historical window for cold-start.
 * Use this once after seeding so the dashboard has content to show.
 * Subsequent live cron runs use the standard 60-min window.
 */
import { config } from "dotenv";
config({ path: ".env.local" });

// Override the detection window before importing signals.ts
process.env.SIGNAL_WINDOW_MIN = "43200"; // 30 days
process.env.SIGNAL_MIN_SCORE = "10";     // looser score gate during backfill

(async () => {
  const { detectSignals, persistSignals } = await import("../lib/signals");
  const candidates = await detectSignals();
  console.log(`Found ${candidates.length} candidates over 30d window`);
  for (const c of candidates.slice(0, 20)) {
    console.log(`  ${c.token_symbol || c.token_address.slice(0, 8)}: ${c.buyer_count} buyers, $${c.combined_volume_usd.toFixed(0)}`);
  }
  const ids = await persistSignals(candidates);
  console.log(`Persisted ${ids.length} signals`);
})();
