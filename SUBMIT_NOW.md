# 🚀 Submit to Birdeye Sprint 3 — Step-by-step

**Listing:** https://superteam.fun/earn/listing/birdeye-data-4-week-bip-competition-sprint-3/
**Deadline:** Winner announcement May 11, 2026 (≈4 days)
**Prize pool:** 500 USDC

---

## Step 1 — Open the listing & log in

1. Go to https://superteam.fun/earn/listing/birdeye-data-4-week-bip-competition-sprint-3/
2. Click **"Submit Now"** (top right)
3. Sign in with the wallet/email you use for Superteam Earn (create account if you don't have one — only takes 30 seconds)

## Step 2 — Fill in the submission form

Most Superteam Earn listings use the same fields. Here's what to paste:

### Project name
```
Smart Money Signals — Real-time Solana alpha
```

### Live link / submission URL
```
https://smart-money-sol.vercel.app
```

### GitHub / source code
```
https://github.com/Joederpz/smart-money-signals
```

### Tweet / social link (if asked)
Post a tweet first with this template (tag @bds_birdeye if known):
```
🧠 Built this for the Birdeye BIP Sprint 3:

Smart Money Signals — alerts when 2+ elite Solana wallets cluster-buy the same token. Live on 13 @birdeye_so endpoints.

50% peak hit rate · best call +231% on $GOBALIEN
🤖 Free Telegram bot with 1-click buy buttons

https://smart-money-sol.vercel.app
```

### Description / writeup (paste this):

> **Smart Money Signals** is a Birdeye-native product that detects when 2+ elite Solana wallets cluster-buy the same token in real-time, and alerts you with one-click buy links.
>
> **Built on 13 Birdeye Data API endpoints** spanning the full pipeline:
> - Wallet discovery (`/trader/gainers-losers`) — 494 top-PnL wallets sourced and re-ranked daily
> - Trade ingestion (`/trader/txs/seek_by_time`) — fallback when our primary Helius pipeline rate-limits
> - Token enrichment (`/defi/token_overview`, `/defi/multi_price`, `/defi/ohlcv`)
> - Risk scoring (`/defi/v3/token/holder` for top-10 concentration, `/defi/token_security` for mint authority checks)
> - Trending discovery (`/defi/token_trending`, `/defi/v3/token/trade`, `/defi/v3/token/new_listing`)
> - Live wallet portfolios (`/v1/wallet/token_list`)
>
> **Live track record (last 14 days):** 50% peak hit rate across 8 quality signals (score ≥ 30). Best call: **+231% peak return on $GOBALIEN** ($1 → $3.31 if exited at peak). 13% of signals reached +100% peak.
>
> **Distribution:** Working Telegram bot (@PhantomEdgeSmartMoneyBot) with inline keyboard buttons (⚡Jupiter, 🌊 Raydium, 📊 Dexscreener, 🦅 Birdeye, 🔍 Full Signal). Public free API. Embeddable widget.
>
> **What's unique:**
> - Two signal types: cluster-buys (2+ wallets, 60min window) AND elite single-wallet picks (top-15 wallets buying solo)
> - Take-profit framing throughout — measures peak return (best achievable exit), not "held to current price"
> - Backtest simulator with disciplined-trader model (configurable take-profit + stop-loss) shows +59% return on default settings
>
> Built for the Birdeye BIP Sprint 3. Code is open-source.

### Demo video (optional)
If asked for video, link to either:
- A Loom recording (record while following `DEMO_SCRIPT.md`)
- Or paste: "Live demo at https://smart-money-sol.vercel.app — case study walkthrough at /case-study"

If video is required and you don't want to record, use Win+G Game Bar:
1. Open Chrome → smart-money-sol.vercel.app
2. Press Win+Alt+R to start recording (Game Bar)
3. Walk through Home → Track Record → Case Study → API Docs (~45 seconds)
4. Press Win+Alt+R to stop
5. File saves to Videos/Captures
6. Upload to YouTube as Unlisted, paste the link

---

## Step 3 — Submit

Hit the submit button. **Don't wait until day-of.** Submit today so you have buffer if anything needs editing.

---

## Step 4 — Post about it

After submitting, post the tweet from Step 2. Share in Telegram channel `@Smart_MoneySol`. The "build in public" part of the contest name suggests visibility helps.

---

## Need to edit later?

Most Superteam Earn submissions can be edited until the deadline. So submit early with what you have, polish if you spot issues.

---

## Final pre-submit checklist

- [ ] `https://smart-money-sol.vercel.app` loads cleanly
- [ ] Telegram bot (`@PhantomEdgeSmartMoneyBot`) responds to `/start`
- [ ] GitHub repo is public (`https://github.com/Joederpz/smart-money-signals`)
- [ ] Track record shows real numbers (not "—" everywhere)
- [ ] Case study page has both TROLLUDI and COPE sections rendered
- [ ] OG image preview works (test by pasting URL into Telegram or Discord — should show a card)

If all 6 are green, you're ready.
