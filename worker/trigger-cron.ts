/**
 * Triggers Vercel cron endpoints from the VPS. Replaces cron-job.org / EasyCron
 * dependency — your Hetzner box owns the schedule, Vercel still does the work.
 *
 * Usage:
 *   tsx worker/trigger-cron.ts <endpoint>
 *
 * Examples:
 *   tsx worker/trigger-cron.ts detect-signals
 *   tsx worker/trigger-cron.ts refresh-pool
 *   tsx worker/trigger-cron.ts scheduled-tweets
 *
 * Env (worker/.env):
 *   CRON_SECRET — the Bearer token Vercel cron routes expect
 *   VERCEL_BASE — defaults to https://smart-money-sol.vercel.app
 */
import * as dotenv from "dotenv";
import * as path from "path";

dotenv.config({ path: path.join(__dirname, ".env") });
dotenv.config({ path: path.join(__dirname, "..", ".env.local") });

const CRON_SECRET = process.env.CRON_SECRET;
const VERCEL_BASE = process.env.VERCEL_BASE || "https://smart-money-sol.vercel.app";

if (!CRON_SECRET) {
  console.error("[trigger-cron] CRON_SECRET not set in worker/.env");
  process.exit(1);
}

const endpoint = process.argv[2];
if (!endpoint) {
  console.error("[trigger-cron] usage: tsx worker/trigger-cron.ts <endpoint>");
  console.error("[trigger-cron] e.g.    tsx worker/trigger-cron.ts detect-signals");
  process.exit(1);
}

async function main() {
  const url = `${VERCEL_BASE}/api/cron/${endpoint}`;
  const start = Date.now();
  console.log(`[trigger-cron] → ${url}`);

  // Vercel function timeout is 90s for cron routes. Give curl 100s headroom.
  const ctrl = new AbortController();
  const timeoutId = setTimeout(() => ctrl.abort(), 100_000);

  try {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${CRON_SECRET}` },
      signal: ctrl.signal
    });
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    const body = await res.text();
    if (res.ok) {
      console.log(`[trigger-cron] ✓ ${endpoint} ${res.status} · ${elapsed}s`);
      // Print response (typically small JSON status)
      console.log(body.slice(0, 500));
    } else {
      console.error(`[trigger-cron] ✗ ${endpoint} ${res.status} · ${elapsed}s`);
      console.error(body.slice(0, 500));
      process.exit(1);
    }
  } catch (e: any) {
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    if (e.name === "AbortError") {
      console.error(`[trigger-cron] ✗ ${endpoint} TIMEOUT after ${elapsed}s`);
    } else {
      console.error(`[trigger-cron] ✗ ${endpoint} ERROR: ${e.message}`);
    }
    process.exit(1);
  } finally {
    clearTimeout(timeoutId);
  }
}

main();
