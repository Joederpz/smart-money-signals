# Smart Money Signals

> Real-time alpha feed from Solana's top-performing wallets PLUS three new
> signal types built on Birdeye's **Token Holder Chart API** in 24 hours.
> Submitted for [Birdeye Build-in-Public Sprint 3](https://bds.birdeye.so/blog/detail/birdeye-data-build-in-public-competition-7000-in-rewards-for-on-chain-builders).

## 🦅 Sprint 3 Build — Token Holder Chart API

| Date | Event |
|---|---|
| **May 7** | Birdeye releases the Token Holder Chart API |
| **May 8** | We ship three new signal types built on top of it |

**🦅 Stealth Accumulation** — fires when holder count grows ≥2% in minutes while price stays flat. Catches accumulation BEFORE smart money clusters confirm. [First fire: $HATCHER #223](https://smart-money-sol.vercel.app/signal/223). Top fire so far: $ALIEN +184% holders.

**🩸 Holder Bleed** — the inverse pattern. Fires when holders distribute ≥3% while price still holds. Same data feed, opposite use case = early rug warning before the price chart confirms. **Two-sided alpha from one API.**

**🎓 Pump.fun → Raydium Graduation** — detects when a fresh pump.fun mint we just discovered crosses the bonding-curve threshold and migrates to Raydium with real DEX liquidity.

**HolderChart on every signal page** — multi-source line chart (signal-time captures + snapshot baselines + live readings + history log). The visual price charts can't show.

**🌐 Live:** [smart-money-sol.vercel.app](https://smart-money-sol.vercel.app)
**📊 Track record:** [smart-money-sol.vercel.app/track-record](https://smart-money-sol.vercel.app/track-record)
**🔌 Public API:** [smart-money-sol.vercel.app/api-docs](https://smart-money-sol.vercel.app/api-docs)
**🧩 Embeddable widget:** [smart-money-sol.vercel.app/widget](https://smart-money-sol.vercel.app/widget)
**📱 Telegram:** [t.me/Smart_MoneySol](https://t.me/Smart_MoneySol)
**🐦 X:** [@Smart_MoneySOL](https://twitter.com/Smart_MoneySOL)

[![Birdeye API](https://img.shields.io/badge/Birdeye-API-7c5cff)](https://bds.birdeye.so)
[![Next.js](https://img.shields.io/badge/Next.js-16-black)](https://nextjs.org)
[![Vercel](https://img.shields.io/badge/Deploy-Vercel-black)](https://vercel.com)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://opensource.org/licenses/MIT)

---

## What it does

Smart Money Signals fires real-time alerts across **five signal types**:

- 🚨 **Cluster** — 2+ top-PnL wallets co-buy the same token in 60 min
- 👑 **Elite** — single top-15 PnL wallet makes a conviction buy alone
- 🦅 **Stealth Accumulation** *(NEW — Sprint 3)* — holder count rises while price stays flat (pre-cluster)
- 🩸 **Holder Bleed** *(NEW — Sprint 3)* — holders distribute while price holds (pre-rug)
- 🎓 **Graduation** *(NEW — Sprint 3)* — fresh pump.fun mints crossing the bonding-curve threshold

Each signal is scored 0–100, enriched with token security data + AI commentary, and pushed everywhere a trader lives:

- 🌐 **Web dashboard** — live ranked feed with one-click Jupiter swap
- 📱 **Telegram channel + bot** — instant alerts, watchlists, custom alert rules
- 🐦 **X/Twitter** — high-conviction signals (score ≥75), throttled
- 💬 **Discord webhooks** — broadcast to your own server
- 📲 **Web push** — browser notifications
- 🔌 **Public API** — pull JSON or stream via SSE
- 🧩 **Embeddable widget** — drop a live feed onto any site

Every signal auto-tracks performance: we capture **1h / 6h / 24h price snapshots** and show real PnL receipts. No fake numbers, no cherry-picking — the [/track-record](https://smart-money-sol.vercel.app/track-record) page shows every signal we've fired with its actual return.

## Why this approach beats the alternatives

| Approach | Problem |
|---|---|
| Watch a single whale | Noise, single point of failure, can be front-run |
| ML the entire chain | Overfit, opaque, expensive |
| Public sentiment / hype tracking | Lagging indicator, you're already late |
| **Coordinated buys across multiple independently-profitable wallets** | **Strong signal of real conviction in a 5–15 min actionable window** |

The hard part isn't detection — it's **wallet quality**. Most "smart money" tools track 500+ wallets indiscriminately and drown the real signal in noise. We do the opposite:

### Wallet quality pipeline

1. **Multi-window cross-reference** — daily auto-import from Birdeye gainers, but only keep wallets that appear in **2+ time windows** (today + yesterday + 1W + 1M). Filters out one-shot luck.
2. **Active-trader cut** — wallets dormant 7+ days with <$5k 30d PnL get auto-culled.
3. **Composite ranking** — `pnl_30d/1k + trades_7d×2 + win_rate×50` surfaces consistent winners over whales sitting on cash.
4. **Self-healing** — daily cron refreshes the wallet set so it never goes stale.

Result: ~25–60 active alpha generators, not 500 dormant whales.

### Strict signal filters

A buy cluster only becomes a signal if **all** are true:

- ≥2 unique wallets, each ranked top-60 OR with $5k+ 30d PnL
- At least one buyer's trade in last 24h (freshness)
- Token liquidity ≥ $25k
- Token 24h volume ≥ $5k
- Token market cap ≥ $50k
- Token isn't a quote/wrapper (SOL, USDC, mSOL, etc — auto-excluded)
- Composite score ≥ 20 after weighting

We'd rather fire 0 signals on a quiet day than spam losers.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                       Birdeye Data API                      │
└──┬──────────────┬─────────────┬─────────────┬───────────────┘
   │              │             │             │
   │ /trader      │ /wallet     │ /defi       │ /defi
   │ gainers-     │ portfolio   │ token_      │ ohlcv
   │ losers       │             │ overview    │
   ▼              ▼             ▼             ▼
┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐
│ auto-    │  │ poll-    │  │ refresh- │  │ snapshot │
│ import   │  │ wallets  │  │ signal-  │  │ 1h/6h/24h│
│ daily    │  │ 3 min    │  │ prices   │  │ capture  │
└────┬─────┘  └────┬─────┘  └────┬─────┘  └────┬─────┘
     │             │             │             │
     ▼             ▼             ▼             ▼
┌─────────────────────────────────────────────────────────────┐
│                      Supabase (Postgres)                    │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────────┐    │
│  │ wallets  │ │ trades   │ │ signals  │ │ posts        │    │
│  │ + ranks  │ │ idempo-  │ │ + 1h/6h/ │ │ tg/x/discord │    │
│  │ + PnL    │ │ tent     │ │ 24h pnl  │ │ receipts     │    │
│  └──────────┘ └──────────┘ └──────────┘ └──────────────┘    │
└──────────┬──────────────────────────────────────────────────┘
           │
   ┌───────┴───────────────┬───────────────────┬───────────┐
   ▼                       ▼                   ▼           ▼
┌─────────┐  ┌──────────────────┐  ┌──────────────┐  ┌───────────┐
│ Next.js │  │ Telegram bot     │  │ X bot        │  │ Public API│
│ web app │  │ /alert /watch    │  │ score ≥75    │  │ + SSE +   │
│ + push  │  │ /pnl etc.        │  │ throttled    │  │ widget    │
└─────────┘  └──────────────────┘  └──────────────┘  └───────────┘
```

## Signal scoring

```
buyer_weight   = Σ 1 / sqrt(rank)              # rewards top-ranked buyers
volume_weight  = log10(1 + USD volume) / 5
recency_weight = 1 / (1 + minutes / 30)
score = 25·buyer + 25·volume + 50·recency      # clamped 0–100
```

PnL is computed locally from raw trades using average-cost basis — no third-party PnL service.

## Public API

All endpoints are read-only, no auth required, free.

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/signals?limit=50` | Recent signals JSON |
| GET | `/api/signals/:id/performance` | Full PnL receipts (1h/6h/24h/live) |
| GET | `/api/signals/stats?days=30` | Aggregate hit rate, avg PnL, score buckets |
| GET | `/api/signals/stream` | Server-sent events stream of new signals |
| GET | `/api/wallets` | Ranked wallet leaderboard |
| GET | `/api/wallets/top-traders?type=today` | Birdeye gainers + our tracking overlay |
| GET | `/api/tokens/new?limit=20` | Trending tokens × smart-money signals |
| GET | `/api/health` | Pipeline status (use for uptime monitoring) |

Full reference with curl/Python/Node examples: [/api-docs](https://smart-money-sol.vercel.app/api-docs)

## Embeddable widget

```html
<iframe
  src="https://smart-money-sol.vercel.app/embed/feed?theme=dark"
  width="520" height="640" frameborder="0"
  style="border-radius: 16px;"
></iframe>
```

Drop into any blog, Substack, or personal site. No API key. Live preview + size/theme picker at [/widget](https://smart-money-sol.vercel.app/widget).

## Birdeye endpoints used

- `/trader/gainers-losers` — multi-window wallet discovery (today/yesterday/1W/1M)
- `/trader/txs/seek_by_time` — wallet trade history (every poll)
- `/v1/wallet/token_list` — wallet portfolio (per-wallet detail)
- `/defi/token_overview` — token meta, liquidity, market cap
- `/defi/price` — fast price refresh + snapshots
- `/defi/multi_price` — batched price fetch
- `/defi/v3/token/holder` — top-holder concentration (security flag)
- `/defi/ohlcv` — price chart on signal detail page
- `/defi/token_trending` — trending overlay + discovery
- `/defi/v2/markets` — DEX market detail
- `/defi/v3/token/trade` — recent token trades

## Setup (run it yourself)

```bash
git clone https://github.com/Joederpz/smart-money-signals
cd smart-money-signals
npm install
cp .env.example .env.local
```

Fill in:
- `BIRDEYE_API_KEY` — free at [bds.birdeye.so](https://bds.birdeye.so)
- `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` — free at [supabase.com](https://supabase.com)
- `TELEGRAM_BOT_TOKEN` — optional, create via [@BotFather](https://t.me/BotFather)
- `CRON_SECRET` — random string for cron auth

Run the SQL in `lib/schema.sql` in Supabase, then:

```bash
npm run seed       # seed initial wallet set
npm run dev        # start local dashboard
```

### Schedule the crons

The system has 4 production crons. Schedule each on [cron-job.org](https://cron-job.org) (or Vercel Cron if you have Pro):

| Cron | Schedule | Purpose |
|---|---|---|
| `/api/cron/poll-wallets` | every 3 min | Pull trades, recompute PnL/ranks |
| `/api/cron/detect-signals` | every 3 min | Detect clusters, persist, post |
| `/api/cron/refresh-signal-prices` | every 15 min | Live PnL + 1h/6h/24h snapshots |
| `/api/cron/auto-import-wallets` | daily 00:00 UTC | Refresh wallet set from Birdeye |

All accept `Authorization: Bearer ${CRON_SECRET}`.

## Deploy

```bash
vercel --prod
```

Set env vars in the Vercel dashboard. That's it.

## Project structure

```
app/
├── page.tsx                       # live signal feed
├── track-record/page.tsx          # equity curve + interactive backtester
├── signal/[id]/page.tsx           # signal detail with 1h/6h/24h receipts
├── wallet/[address]/page.tsx      # wallet bio + signal track record
├── token/[address]/page.tsx       # token detail
├── trending/page.tsx              # Birdeye trending × smart-money overlay
├── leaderboard/page.tsx           # wallet ranking
├── stats/page.tsx                 # aggregate stats by score bucket
├── discover/page.tsx              # untracked wallets from Birdeye
├── widget/page.tsx                # embed code generator
├── api-docs/page.tsx              # public API documentation
├── about/page.tsx                 # how it works
├── embed/feed/page.tsx            # iframe widget
└── api/
    ├── signals/                   # public read API
    ├── wallets/                   # public read API
    ├── tokens/                    # trending + security
    ├── health/                    # pipeline status
    ├── cron/                      # 4 production crons
    └── debug/                     # candidates, audit, cull (DEBUG_KEY)

lib/
├── birdeye.ts                     # typed API client
├── db.ts                          # Supabase client (public + admin)
├── schema.sql                     # full DB schema
├── pnl.ts                         # avg-cost PnL
├── signals.ts                     # detection + scoring + persistence
├── telegram.ts                    # TG bot + watchlists + alert rules
├── xpost.ts                       # X OAuth posting
└── discord.ts                     # webhook broadcaster

components/
├── SignalCard.tsx                 # feed card with rank badges + buy CTA
├── EquityCurve.tsx                # SVG equity curve on track-record
├── BacktestSimulator.tsx          # interactive strategy backtester
├── WalletScorecard.tsx            # per-wallet signal track record
├── SignalReplay.tsx               # candle chart with signal marker
└── ...
```

## License

MIT — fork it, run it, modify it. If you ship something with it, drop a star.

## Author

Built by **Joseph Armienti** — [@Smart_MoneySOL](https://twitter.com/Smart_MoneySOL) on X.
