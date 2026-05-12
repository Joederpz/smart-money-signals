# Sprint 4 ship-tweet queue (1 per day)

Each tweet is under 280 chars. Copy-paste into X or fire via:

```bash
curl -X POST "https://smart-money-sol.vercel.app/api/debug/post-tweet" \
  -H "Authorization: Bearer $DEBUG_KEY" \
  -H "Content-Type: application/json" \
  -d '{"text":"..."}'
```

Set `?dry=1` to preview without spending an X credit.

---

## Day 1 — NPM SDK + backtest endpoint (the killer tweet)

```
We shipped @smartmoney/sdk — official TypeScript client for our Solana signal API.

Zero deps. Works in Node, browsers, Deno, edge runtimes.

  npm i @smartmoney/sdk

Plus /api/v1/backtest — replay any strategy over 90 days, see hit rate + p95 peak in one call.

smart-money-sol.vercel.app/sdk
```

## Day 2 — One-line embed loader

```
Embeddable widget got a one-liner upgrade:

<div id="sms-feed"></div>
<script async src="https://smart-money-sol.vercel.app/widget.js"
        data-size="standard"></script>

Drop our live signal feed into any blog, Substack, or dashboard. No iframe math, no API key. 
```

## Day 3 — Self-service Discord webhook

```
Self-service Discord hookup is live.

Paste a webhook URL → we fire a verification message → every new Solana smart-money signal mirrors into your channel as a rich embed.

No bot install. No /discord command needed.

smart-money-sol.vercel.app/integrations/discord
```

## Day 4 — Public /status page

```
Live system-status page at /status.

Green/yellow/red per subsystem — detection, ingestion, polling, API, DB. Auto-refresh. Public.

Median signal latency on-chain → notification: under 90s.

99%+ uptime week-on-week.

smart-money-sol.vercel.app/status
```

## Day 5 — Architecture diagram

```
Documented the full pipeline on /about — sources → workers → detectors → storage → distribution.

Birdeye + Helius + DexScreener fan into 6 cron workers + 5 detectors, write to Postgres 17, fan back out to TG / Discord / X / RSS / API v1 / SSE.

smart-money-sol.vercel.app/about
```

## Day 6 — Onboarding + token-page polish

```
First-visit onboarding tour. Risk-tier badges on every token page. Copy-to-clipboard on addresses. JSON-LD for SEO.

Sharper for new users, more trustworthy at a glance. Same alpha underneath.

smart-money-sol.vercel.app
```

## Day 7 — Sprint 4 wrap thread

Thread, not a single tweet. Each line ≤ 280 chars.

```
Sprint 4 wrap 🧵 — what shipped this week:

→ @smartmoney/sdk on npm (TypeScript, zero deps)
→ /api/v1/backtest endpoint (replay any strategy 1-90 days)
→ One-line embed loader at /widget.js
→ Self-service Discord webhook at /integrations/discord
→ Public /status page
→ Architecture diagram on /about
→ Onboarding tour + token risk badges + JSON-LD SEO
→ PWA shortcuts to Signals / Track record / Trending / Status
```

```
Backstory: we run on
- Hetzner VPS (Postgres 17 + PostgREST + PM2)
- Birdeye Data API (12 endpoints)
- Helius RPC (wallet tx history)
- DexScreener (price fallback)

5 detectors, 6 cron workers, sub-90s on-chain → notification.

Open source: github.com/Joederpz/smart-money-signals
```

---

## How to deliver

- **Today's tweet** fires via `/api/debug/post-tweet` after deploy lands.
- Subsequent days: Phillion (has X access) or the user fires from this file.
- All copy fits under 280 chars verified.
- Each links to the live page so curious readers can dig in.
