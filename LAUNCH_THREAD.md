# X Launch Thread — copy-paste each tweet

Post these 5 tweets in order. After tweet 1 posts, click "Reply" on it and paste tweet 2. Repeat for the rest to form a thread.

---

## Tweet 1/5

Building Smart Money Signals for the @birdeye_so #BirdeyeAPI Sprint 3 🦅

Tracks Solana's top-PnL wallets in real time and alerts the moment 2+ of them buy the same token in a 60-min window.

5-day build. Live feed + Telegram + auto-tweets here.

Day 1 ↓ 🧵

---

## Tweet 2/5

How it works:

I seed 60 high-PnL Solana wallets pulled live from Birdeye's gainers leaderboard.

Every 3 min: pull each wallet's recent swaps via /trader/txs/seek_by_time, recompute 30-day PnL with avg-cost basis, re-rank.

Every 5 min: scan for tokens being accumulated.

---

## Tweet 3/5

Each candidate gets a score 0-100:

buyer_weight = Σ 1/√rank
volume_weight = log10(1 + $vol) / 5
recency_weight = 1 / (1 + min/30)
score = 25·buyer + 25·vol + 50·recency

Score ≥ 75 → auto-tweet here.
≥ 30 → Telegram firehose.
Liquidity filter: ≥$1k.

---

## Tweet 4/5

Status after Day 1:

📊 60 top wallets tracked
📈 2,400+ trades indexed
🚨 14 signals fired
🌐 Live: smart-money-sol.vercel.app

Most-accumulated so far: $AGI — 4 independent top wallets bought it.

Stack: Next.js + Supabase + Birdeye + Groq AI + Telegram. Open source.

---

## Tweet 5/5

Why this approach:

Watching one whale = noise.
ML-ing the entire chain = no signal.

Coordinated buys across multiple independently-profitable wallets = real conviction trades you can act on in a 5-15 min window.

Thanks @birdeye_so for the data. Sprint 3 alpha 👀

#Solana #BirdeyeAPI
