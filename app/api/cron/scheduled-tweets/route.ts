/**
 * Cron: post any scheduled tweets whose scheduled_for time has passed.
 *
 * Storage: queue lives in app_state.value as a JSONB array.
 * Each item: { text, scheduled_for (ISO), posted_at?, tweet_id?, error? }
 *
 * This endpoint can be called by:
 * - Existing external cron (cron-job.org)
 * - Chained from poll-wallets (already chains to detect-signals)
 * - Manually via DEBUG_KEY for testing
 *
 * Daily cap: respects X_DAILY_LIMIT to protect credit budget.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { xPost } from "@/lib/xpost";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type ScheduledTweet = {
  id: string;
  text: string;
  scheduled_for: string;
  posted_at?: string;
  tweet_id?: string;
  error?: string;
};

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();
  const { data: row } = await sb
    .from("app_state")
    .select("value")
    .eq("key", "scheduled_tweets")
    .maybeSingle();

  const queue: ScheduledTweet[] = (row?.value as ScheduledTweet[]) || [];
  const now = Date.now();

  // Find due, unposted tweets
  const due = queue.filter(
    (t) => !t.posted_at && !t.error && new Date(t.scheduled_for).getTime() <= now
  );

  if (!due.length) {
    return NextResponse.json({
      ok: true,
      checked: queue.length,
      due: 0,
      pending: queue.filter((t) => !t.posted_at && !t.error).length
    });
  }

  // Daily cap check — respect X_DAILY_LIMIT
  const dailyLimit = parseInt(process.env.X_DAILY_LIMIT || "8");
  const since = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const { count: postsLast24h } = await sb
    .from("posts")
    .select("*", { count: "exact", head: true })
    .eq("channel", "x")
    .gte("posted_at", since);

  const remaining = Math.max(0, dailyLimit - (postsLast24h || 0));
  const toPost = due.slice(0, remaining);

  // Post each due tweet
  const results: any[] = [];
  for (const tweet of toPost) {
    try {
      const res = await xPost(tweet.text);
      if (res.ok && res.id) {
        tweet.posted_at = new Date().toISOString();
        tweet.tweet_id = res.id;
        await sb.from("posts").insert({
          signal_id: null, // null because not a signal post
          channel: "x",
          external_id: res.id
        });
        results.push({ id: tweet.id, ok: true, tweet_id: res.id });
      } else {
        tweet.error = res.error || "unknown";
        results.push({ id: tweet.id, ok: false, error: res.error });
      }
    } catch (e: any) {
      tweet.error = e?.message || "exception";
      results.push({ id: tweet.id, ok: false, error: e?.message });
    }
    // Small delay to avoid rapid-fire
    await new Promise((r) => setTimeout(r, 1000));
  }

  // Save updated queue back to app_state
  await sb.from("app_state").upsert({ key: "scheduled_tweets", value: queue });

  return NextResponse.json({
    ok: true,
    checked: queue.length,
    due: due.length,
    posted: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
    dailyLimitRemaining: remaining - results.filter((r) => r.ok).length
  });
}

// POST: replace the entire queue (for setting up the schedule)
export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!debugOk) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const tweets: ScheduledTweet[] = body.tweets || [];

  // Validate
  for (const t of tweets) {
    if (!t.text || !t.scheduled_for) {
      return NextResponse.json({ error: "each tweet needs text + scheduled_for" }, { status: 400 });
    }
    if (t.text.length > 280) {
      return NextResponse.json({ error: `tweet ${t.id || t.text.slice(0,30)} > 280 chars` }, { status: 400 });
    }
  }

  const sb = adminClient();
  await sb.from("app_state").upsert({ key: "scheduled_tweets", value: tweets });

  return NextResponse.json({ ok: true, queued: tweets.length });
}
