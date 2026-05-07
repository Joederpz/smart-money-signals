# Contest Submission Assets

I successfully captured 7 screenshots through the Chrome MCP, but the `save_to_disk` flag didn't actually write files — the images only appeared as previews in our chat. Here's how to recreate them in 5 minutes (and they're the same screenshots you can preview by scrolling up in our conversation).

---

## Quickest path: take screenshots manually

For each URL below, open it in Chrome at **1280×800** zoom 100%, then take a screenshot with **Win+Shift+S** (Snipping Tool — comes with Windows).

### Screenshot 1 — Home hero
**URL:** https://smart-money-sol.vercel.app/
**Capture:** Top of page, hero down through Performance receipts
**Why it matters:** Shows "Built on Birdeye Data API" badge, 13 endpoints link, 4 hero stats, Performance receipts (11 signals, +9.2% avg, 64% hit rate, +231% best call)

### Screenshot 2 — Live signals grid (the moneyshot)
**URL:** https://smart-money-sol.vercel.app/
**Capture:** Scroll to the live signals grid — frame to show the **GOBALIEN card with `+231%` peak badge AND `-99.1%` current price** side by side
**Why it matters:** Single image proves the take-profit thesis (peak vs current divergence). Also shows risk tier variety (CAUTION + LOW RISK).

### Screenshot 3 — Track record hero
**URL:** https://smart-money-sol.vercel.app/track-record
**Capture:** Top of page, including the gradient "**50% of signals went green**" headline, 4 big-stat tiles, take-profit table
**Why it matters:** This is your strongest visual stat — "50% peak hit rate · best +231%". The take-profit table colored by tier reads like a quant report.

### Screenshot 4 — Recent winning calls gallery
**URL:** https://smart-money-sol.vercel.app/track-record
**Capture:** Scroll down to the "🏆 Recent winning calls" gallery — frame shows 4 winning cards including **GOBALIEN +231% with the EXPLOSIVE badge**
**Why it matters:** Each winner as a visual card. The 🚀 EXPLOSIVE badge on GOBALIEN draws the eye.

### Screenshot 5 — Case study hero
**URL:** https://smart-money-sol.vercel.app/case-study
**Capture:** Top of page through Signal #1 + Signal #2 in the timeline
**Why it matters:** Demonstrates real signal arc: rank #32/#54 entered → +11.6% at 1h → rank #22 (top-25) joined → **+41.8% peak**.

### Screenshot 6 — Signal detail (the proof)
**URL:** https://smart-money-sol.vercel.app/signal/83
**Capture:** Top of page, header through Performance receipts (peak hero + 1h/6h/24h/Now grid)
**Why it matters:** Shows **PEAK RETURN +230.9%** with "$1 → $3.31 if you exited at peak" calculation. Mathematical proof of the strategy: 1h +84%, 6h +166%, 24h -95.7%.

### Screenshot 7 — About page (Birdeye attribution)
**URL:** https://smart-money-sol.vercel.app/about
**Capture:** Scroll to the "Built on Birdeye Data API" section — full endpoint inventory grouped by purpose (Wallet discovery, Trade ingestion, Token data, Risk, Trending)
**Why it matters:** Lists all **13 Birdeye endpoints** with explanations. This is what judges look for to verify deep API integration.

---

## Even faster: just submit URLs + GitHub

The Superteam Earn submission form likely accepts URLs in addition to (or instead of) video. You can submit:

| Field | Value |
|---|---|
| Live demo | `https://smart-money-sol.vercel.app` |
| Code repo | `https://github.com/Joederpz/smart-money-signals` |
| Telegram bot | `https://t.me/PhantomEdgeSmartMoneyBot` |
| Channel | `https://t.me/Smart_MoneySol` |
| Best feature page | `https://smart-money-sol.vercel.app/track-record` |
| Case study | `https://smart-money-sol.vercel.app/case-study` |
| Birdeye integration | `https://smart-money-sol.vercel.app/about` |

The judges will click through the live site themselves — that's the most authentic demo. Screenshots are nice-to-have but not required.

---

## Optional video path (if the form requires one)

1. Open OBS Studio (already installed) or Win+G Game Bar
2. Open `DEMO_SCRIPT.md` for the structured shot list
3. Record a single take (~60 seconds) following the script
4. Export as MP4
5. Upload to YouTube unlisted, paste the link in the submission

---

## Submission writeup (paste into the form)

> **Smart Money Signals** is a Birdeye-native product that detects when 2+ elite Solana wallets cluster-buy the same token in real time. Built on **13 Birdeye Data API endpoints** spanning wallet discovery (`/trader/gainers-losers`), trade ingestion (`/trader/txs/seek_by_time`), token enrichment (`/defi/token_overview`, `/defi/v3/token/holder`), risk scoring, and trending discovery.
>
> **Live track record** (last 14 days): **50% peak hit rate** across 8 quality signals, with a top call of **+231% peak return** on $GOBALIEN ($1 → $3.31 if you exited at peak). 13% of signals reached +100% peak.
>
> **Distribution:** Working Telegram bot (@PhantomEdgeSmartMoneyBot) with one-click Jupiter / Raydium / Birdeye buy buttons on every alert. 494 wallets tracked, polled every few minutes via Helius for cost efficiency while Birdeye powers the high-value enrichment calls.
>
> Live: https://smart-money-sol.vercel.app
> Repo: https://github.com/Joederpz/smart-money-signals
