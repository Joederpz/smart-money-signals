/**
 * One-shot: post the launch thread to X as @cat_rocket41275.
 * Each tweet replies to the previous so it forms a thread.
 */
import { config } from "dotenv";
config({ path: ".env.local" });

const TWEETS = [
  `Building Smart Money Signals for the @birdeye_so #BirdeyeAPI Sprint 3 🦅

Tracks Solana's top-PnL wallets in real time and alerts the moment 2+ of them buy the same token in a 60-min window.

5-day build. Live feed + Telegram + auto-tweets here.

Day 1 ↓ 🧵`,

  `How it works:

I seed 60 high-PnL Solana wallets pulled live from Birdeye's gainers leaderboard.

Every 3 min: pull each wallet's recent swaps via /trader/txs/seek_by_time, recompute 30-day PnL with avg-cost basis, re-rank.

Every 5 min: scan for tokens being accumulated.`,

  `Each candidate gets a score 0-100:

buyer_weight = Σ 1/√rank
volume_weight = log10(1 + $vol) / 5
recency_weight = 1 / (1 + min/30)
score = 25·buyer + 25·vol + 50·recency

Score ≥ 75 → auto-tweet here.
≥ 30 → Telegram firehose.
Liquidity filter: ≥$1k.`,

  `Status after Day 1:

📊 60 top wallets tracked
📈 2,435 trades indexed
🚨 14 signals fired

Most-accumulated so far: $AGI — 4 independent top wallets bought it.

Stack: Next.js + Supabase + Birdeye API + Telegram + this bot. Open source. Live URL deploying tomorrow.`,

  `Why this approach:

Watching one whale = noise.
ML-ing the entire chain = no signal.

Coordinated buys across multiple independently-profitable wallets = real conviction trades you can act on in a 5-15 min window.

Thanks @birdeye_so for the data. Sprint 3 alpha 👀

#Solana #BirdeyeAPI`
];

async function getValidToken(): Promise<string> {
  const access = process.env.X_OAUTH2_ACCESS_TOKEN!;
  return access;
}

async function refreshAndRetry(): Promise<string | null> {
  const refresh = process.env.X_OAUTH2_REFRESH_TOKEN!;
  const clientId = process.env.X_OAUTH2_CLIENT_ID!;
  const clientSecret = process.env.X_OAUTH2_CLIENT_SECRET!;
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const res = await fetch("https://api.twitter.com/2/oauth2/token", {
    method: "POST",
    headers: {
      authorization: `Basic ${basic}`,
      "content-type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refresh,
      client_id: clientId
    })
  });
  if (!res.ok) {
    console.error("Refresh failed:", res.status, await res.text());
    return null;
  }
  const j = (await res.json()) as { access_token: string; refresh_token: string };
  console.log("New access token (save this!):", j.access_token);
  console.log("New refresh token (save this!):", j.refresh_token);
  return j.access_token;
}

async function postTweet(text: string, replyTo?: string, token?: string): Promise<{ id: string } | null> {
  const body: any = { text };
  if (replyTo) body.reply = { in_reply_to_tweet_id: replyTo };
  const res = await fetch("https://api.twitter.com/2/tweets", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token || (await getValidToken())}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const txt = await res.text();
    if (res.status === 401) {
      console.log("Token expired, refreshing…");
      const fresh = await refreshAndRetry();
      if (fresh) return postTweet(text, replyTo, fresh);
    }
    console.error("Post failed:", res.status, txt);
    return null;
  }
  return (await res.json()).data;
}

async function main() {
  let prevId: string | undefined;
  for (let i = 0; i < TWEETS.length; i++) {
    const t = TWEETS[i];
    console.log(`\nTweet ${i + 1}/${TWEETS.length} (${t.length} chars):`);
    console.log(t);
    if (t.length > 280) {
      console.error("⚠️ Over 280 chars, aborting");
      process.exit(1);
    }
    const result = await postTweet(t, prevId);
    if (!result) {
      console.error("Aborting — failed at tweet", i + 1);
      process.exit(1);
    }
    console.log(`✓ Posted: https://x.com/cat_rocket41275/status/${result.id}`);
    prevId = result.id;
    if (i < TWEETS.length - 1) await new Promise((r) => setTimeout(r, 2500));
  }
  console.log("\n✅ Thread complete!");
}
main();
