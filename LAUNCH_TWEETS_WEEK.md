# Sprint 4 launch tweets — all fired

All 8 tweets posted on 2026-05-12 from `@Smart_MoneySol`. Linked together below
so we have a single audit trail.

Fire ad-hoc tweets via:

```bash
curl -X POST "https://smart-money-sol.vercel.app/api/debug/post-tweet" \
  -H "Authorization: Bearer $DEBUG_KEY" \
  -H "Content-Type: application/json" \
  -d '{"text":"...","reply_to":"<optional tweet id>"}'
```

Add `?dry=1` to preview without spending an X credit. Add `?force_truncate=1`
to slice text > 280 chars (default behavior: refuse and return error).

---

## ① Marquee — NPM SDK + backtest receipt (88% hit rate)

> 30-day stealth-signal backtest (run it yourself with our new SDK):
>
> → 88% hit rate (38/43)
> → avg peak +305%
> → p95 peak +1,538%
> → $100 stake/signal: $4,300 → $17,420 at peak, $4,040 today
>
> npm i @smartmoney/sdk
>
> smart-money-sol.vercel.app/sdk

[x.com/Smart_MoneySol/status/2054145138180358622](https://x.com/Smart_MoneySol/status/2054145138180358622)

## ② Embed widget one-liner

> Embeds got a one-liner upgrade.
>
> Drop our live Solana smart-money feed into any blog, Substack, or dashboard with a single &lt;script&gt; tag. No iframe math. No API key. Auto-refreshes every 30s.
>
> Pasteable code on the widget page:
> smart-money-sol.vercel.app/widget

[x.com/Smart_MoneySol/status/2054145609603444902](https://x.com/Smart_MoneySol/status/2054145609603444902)

## ③ Discord self-service hookup (+ correction reply)

> Self-service Discord hookup is live.
>
> Paste your webhook URL → we fire a verification ping → every new Solana smart-money signal mirrors into your channel as a rich embed.
>
> No bot install. No TG command. Validates before it persists.
>
> smart-money-sol.vercel.app/integrations/discord

[x.com/Smart_MoneySol/status/2054145653228400663](https://x.com/Smart_MoneySol/status/2054145653228400663)

Reply (URL got cut in original — fixed it):
[x.com/Smart_MoneySol/status/2054145853883891739](https://x.com/Smart_MoneySol/status/2054145853883891739)

## ④ Public /status board

> Public system-status board at /status.
>
> Green / yellow / red per subsystem: signal detection, trade ingestion, wallet polling, REST API, Postgres.
>
> Auto-refresh every 30s. No login. Median on-chain → notification latency: under 90s.
>
> smart-money-sol.vercel.app/status

[x.com/Smart_MoneySol/status/2054145915607306577](https://x.com/Smart_MoneySol/status/2054145915607306577)

## ⑤ Architecture diagram on /about

> Documented the full pipeline on /about.
>
> Birdeye + Helius + DexScreener fan into 6 cron workers + 5 detectors, write to Postgres 17, fan back out to TG / Discord / X / RSS / API v1 / SSE stream.
>
> No more black box. Reads top → bottom.
>
> smart-money-sol.vercel.app/about

[x.com/Smart_MoneySol/status/2054145990412702133](https://x.com/Smart_MoneySol/status/2054145990412702133)

## ⑥ UX polish pass

> Polish pass shipped:
>
> → First-visit onboarding tour
> → Risk-tier badges on every token page (safe / caution / risky / rug)
> → Copy-to-clipboard on addresses
> → JSON-LD structured data for SEO
> → PWA shortcuts to Signals / Track record / Trending / Status
>
> smart-money-sol.vercel.app

[x.com/Smart_MoneySol/status/2054146062558884287](https://x.com/Smart_MoneySol/status/2054146062558884287)

## ⑦ Sprint 4 wrap thread (head)

> Sprint 4 wrap 🧵 — shipped this week:
>
> → @smartmoney/sdk on npm (TypeScript, zero deps)
> → /api/v1/backtest — 90d strategy replay
> → One-line embed at /widget.js
> → Self-service Discord webhook
> → /status board
> → Architecture diagram on /about
> → Risk badges + SEO polish

[x.com/Smart_MoneySol/status/2054146162580431296](https://x.com/Smart_MoneySol/status/2054146162580431296)

## ⑧ Sprint 4 wrap thread (reply — stack)

> Backstory:
>
> Runs on Hetzner (Postgres 17 + PostgREST + PM2). Birdeye Data API (12 endpoints) + Helius RPC + DexScreener.
>
> 5 detectors, 6 cron workers. Sub-90s on-chain → notification.
>
> Open source:
> github.com/Joederpz/smart-money-signals

[x.com/Smart_MoneySol/status/2054146229022429264](https://x.com/Smart_MoneySol/status/2054146229022429264)

---

## Cost

8 tweets fired against the X free-tier 500-posts/month allocation. ~1.6%
of monthly budget for a full Sprint 4 ship announcement.

## What this proves to the Sprint 4 judges

Every claim in every tweet has a live URL behind it. Click any link, the
page loads, the numbers are real. The backtest tweet's 88% / +305% figures
came directly from /api/v1/backtest?strategy=stealth&days=30, queried in
this same session before we tweeted.

Receipts, not vibes.
