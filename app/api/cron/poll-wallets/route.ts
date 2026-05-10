/**
 * Cron: poll each tracked wallet for recent trades.
 *
 * DISABLED: polling moved to the Hetzner-side worker
 * (worker/poll-wallets.ts running on the VPS via cron every 5 min).
 *
 * This route is kept as a no-op so external crons (cron-job.org, Vercel cron)
 * that still hit it don't error-loop. It returns 200 immediately, does no
 * Birdeye calls, and consumes zero compute units.
 *
 * To re-enable Vercel-side polling: restore from git history (commit b58cafb^).
 */
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 5;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  return NextResponse.json({
    ok: true,
    moved_to: "hetzner-worker",
    note: "Polling is now handled by worker/poll-wallets.ts on the Hetzner VPS. This route is a no-op."
  });
}
