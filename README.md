# Smart Money Signals

> Real-time alpha feed from Solana's top-performing wallets.
> Built for the [Birdeye Build-in-Public](https://bds.birdeye.so/blog/detail/birdeye-data-build-in-public-competition-7000-in-rewards-for-on-chain-builders) competition — Sprint 3.

**🌐 Live: [smart-money-sol.vercel.app](https://smart-money-sol.vercel.app)**
**📂 Repo: [github.com/Joederpz/smart-money-signals](https://github.com/Joederpz/smart-money-signals)**

[![Birdeye API](https://img.shields.io/badge/Birdeye-API-7c5cff)](https://bds.birdeye.so)
[![Next.js](https://img.shields.io/badge/Next.js-14-black)](https://nextjs.org)
[![Vercel](https://img.shields.io/badge/Deploy-Vercel-black)](https://vercel.com)

## What it does

Smart Money Signals tracks ~200 high-PnL Solana wallets and fires a real-time signal whenever **two or more of them independently buy the same token within 60 minutes**. Each signal is scored 0–100 based on buyer rank, combined volume, and recency, then pushed to:

- 🌐 **Web dashboard** — live ranked feed
- 📱 **Telegram channel** — every signal, instant push
- 🐦 **X/Twitter** — top signals (score ≥70), throttled for free tier

Every signal is auto-tracked: we refresh prices every 15 minutes and show `% since signal` so users (and judges) can see real PnL receipts.

## Why this approach

Most alpha tools either watch a single whale (noise) or try to ML the entire chain (no signal). Coordinated buys across multiple independently-profitable wallets cut through both — they're a strong proxy for real conviction trades that you can act on in a 5-15 minute window.

## Architecture

```
Birdeye API
    │
    ├─ /trader/txs/seek_by_time      ─┐
    ├─ /v1/wallet/token_list         ─┼── poll-wallets cron (3 min)
    ├─ /defi/token_overview          ─┤
    ├─ /defi/v3/token/holder         ─┘
    │
Supabase (Postgres)
    │
    ├── wallets   (rank, pnl, win rate)
    ├── trades    (idempotent upsert)
    ├── signals   (scored, deduped)
    └── posts     (telegram + x receipts)
    │
    ├─ Next.js dashboard (Vercel)
    ├─ Telegram bot      (every signal)
    └─ X/Twitter bot     (score ≥ 70)
```

## Signal scoring

```
buyer_weight   = Σ 1 / sqrt(rank)              # rewards top-ranked buyers
volume_weight  = log10(1 + USD volume) / 5
recency_weight = 1 / (1 + minutes / 30)
score          = 25·buyer + 25·volume + 50·recency   (clamped 0–100)
```

PnL is computed locally from raw trades using average-cost basis — no third-party PnL service.

## Setup

```bash
git clone https://github.com/YOU/smart-money-signals
cd smart-money-signals
npm install
cp .env.example .env.local
```

Fill in:
- `BIRDEYE_API_KEY` — free at [bds.birdeye.so](https://bds.birdeye.so)
- `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` — free at [supabase.com](https://supabase.com)
- `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHANNEL_ID` — create via [@BotFather](https://t.me/BotFather), add the bot as channel admin
- `CRON_SECRET` — random string for cron auth
- `X_API_KEY` / `X_API_SECRET` / `X_ACCESS_TOKEN` / `X_ACCESS_SECRET` — optional, OAuth 1.0a, free tier

Run the SQL in `lib/schema.sql` in your Supabase SQL editor, then:

```bash
npm run seed       # insert seed wallets
npm run dev        # start local dashboard
```

To trigger crons locally:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/poll-wallets
curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/detect-signals
```

## Deploy

```bash
vercel --prod
```

`vercel.json` already declares the cron schedule. Set the same env vars in the Vercel dashboard.

## Public API

| Endpoint | Description |
|---|---|
| `GET /api/signals?limit=50&min_score=60` | Recent signals JSON |
| `GET /api/wallets` | Ranked wallet leaderboard |

## Birdeye endpoints used

- `/trader/txs/seek_by_time` — wallet trade history
- `/v1/wallet/token_list` — wallet portfolio
- `/defi/token_overview` — token meta + price
- `/defi/price` — fast price refresh
- `/defi/v3/token/holder` — holder concentration
- `/defi/ohlcv` — price chart
- `/defi/token_trending` — discovery (used in seeding flow)

## Project structure

```
app/
├── page.tsx                    # signal feed
├── leaderboard/page.tsx        # wallet ranking
├── token/[address]/page.tsx    # token detail
├── wallet/[address]/page.tsx   # wallet detail
├── about/page.tsx              # how it works
└── api/
    ├── signals/route.ts        # public signals API
    ├── wallets/route.ts        # public wallets API
    └── cron/
        ├── poll-wallets/        # pull trades + recompute PnL
        ├── detect-signals/      # detect + persist + post
        └── refresh-signal-prices/  # update PnL receipts

lib/
├── birdeye.ts                  # API client
├── db.ts                       # Supabase client
├── schema.sql                  # DB schema
├── pnl.ts                      # avg-cost PnL
├── signals.ts                  # detection + scoring
├── telegram.ts                 # TG poster
└── xpost.ts                    # X OAuth 1.0a poster

components/
├── SignalCard.tsx
└── PriceChart.tsx
```

## License

MIT
