# Walk-away health checklist

**Last full audit:** 2026-05-12 23:59 UTC

## Broadcast targets

Every successful signal fans out to:
- **9 DM subscribers** (`subscriptions` table, `wallet='*'`)
- **`@Smart_MoneySol` channel** (`TELEGRAM_CHANNEL_ID` set)
- **`@Smart_MoneySol` X account** if score ≥ 60 (capped 8/day)
- **Discord webhooks** registered via `/integrations/discord` (currently 0)

Ops/admin alerts (e.g. Birdeye CU exhaustion) go **only** to
`TELEGRAM_ADMIN_CHAT_ID` — never to subscribers or channel.

## Birdeye key inventory (rotate when CU exhausts)

Probe any key against `https://public-api.birdeye.so/defi/price?address=So11111111111111111111111111111111111111112`
with `x-api-key:` header — `"success":true` means it has CU.

| key (first…last) | known state as of 2026-05-12 |
|---|---|
| `a3659850…3a4452e8` | exhausted, resets UTC midnight |
| `b63bcce9…ff5c238f` | **active in production** |
| `3c9d715d…b494f17c` | exhausted, resets UTC midnight |
| `c772bdef…cdab2113` | **fresh backup — use next rotation** |

Rotation command (set value, redeploy):
```bash
npx vercel env rm BIRDEYE_API_KEY production --yes
npx vercel env add BIRDEYE_API_KEY production --value=<key> --yes
npx vercel deploy --prod --yes
```


Smart Money Signals is built to run unattended. This doc tells you exactly what's
self-healing, what's monitored, and what's left for you to babysit.

---

## Single source of truth

Bookmark this URL — it auto-refreshes every 60 s and gives you a green/yellow/red
dot per subsystem in one glance:

```
https://smart-money-sol.vercel.app/api/debug/system-check?format=html
```

Auth: `Authorization: Bearer <DEBUG_KEY>` — use a browser extension like ModHeader
(Chrome) or just paste into curl. Same key you used for `/api/cron/detect-signals`.

---

## What's running on its own

| Subsystem | Cadence | Heartbeat key | Notes |
|---|---|---|---|
| `detect-signals` | every 2 min (Hetzner) | inferred from `signals.detected_at` | Fires cluster, elite-single, stealth, graduation, bleed |
| `poll-wallets` | every 5 min (Hetzner — runs **locally** on VPS, not Vercel) | `wallets.last_polled_at` | Heavy Birdeye + Helius ingest |
| `refresh-signal-prices` | every 15 min (Hetzner) | `app_state.last_price_refresh` | Updates `price_now`, `pnl_pct`, `peak_pct` |
| `pump-scan` | every 10 min (Hetzner) | `app_state.last_pump_scan` | Discovers fresh pump.fun mints |
| `trending-snap` | every 30 min (Hetzner) | `app_state.last_trending_snap` | Expands holder-snap pool · soft-fails on Birdeye CU |
| `refresh-trending` | as needed | `api_cache.trending_tokens` | Hydrates /trending · soft-fails on Birdeye CU |
| `ai-digest` | once daily | `app_state.last_ai_digest` | Tweets + TG broadcast |
| `scheduled-tweets` | every 15 min | `posts` table | Quality-gated organic X posts |

All side-effect crons now write a heartbeat row to `app_state` on every successful
run, so the dashboard reports real "last run X minutes ago" per cron.

---

## Self-healing built in

**Birdeye CU exhaustion** — `detect-signals` already has a Telegram alert (sent to
all subscribers) when `lastTradeMinAgo > 120`, instructing you to rotate
`BIRDEYE_API_KEY`. The trending crons now soft-fail (return 200 + skipped flag)
on CU exhaustion so they stop logging errors and let the system reset at UTC
midnight. Cluster + elite + stealth signal flow uses `safeTokenOverview` which
**has not been hitting the CU limit** because it's far less CU-expensive than
`/defi/token_trending`.

**Token rate limits on X** — `xPost()` checks the in-DB daily counter before
posting and gates by score ≥ 60. The `post-tweet` debug endpoint refuses overlong
text (preserves URLs).

**Stale meta** — `refresh-signal-prices` falls back to DexScreener when Birdeye
returns sub-dollar liquidity or `updateUnixTime > 30 min` ago. Stealth signals
bypass meta gates entirely (their pattern IS the signal).

**Auto-tweet failures** — `xPost` auto-refreshes OAuth 2.0 access tokens on 401.

**OG card cache invalidation** — fixed today: cards no longer collapse stat
columns. New shares pick up the fix; existing tweets stay cached on X side.

---

## What to glance at, by frequency

### Every time you remember to check (open the dashboard)

- All rows should be 🟢 except the **two known yellows** (Discord webhooks=0
  until users sign up) and possibly Birdeye (CU exhausted overnight)
- If anything goes 🔴 that wasn't 🔴 before, see "Recovery procedures" below

### Once a day (~1 minute)

- Confirm signal count today is ≥ 5 (last 7-day average)
- Open `https://smart-money-sol.vercel.app/api/v1/stats?days=1` — hit rate should
  not drop below 30% for the day; trend matters more than any single number
- Skim `@Smart_MoneySol` X mentions for new questions to reply to

### Once a week

- Pull `/api/v1/backtest?strategy=stealth&days=7` and sanity-check it
- Glance at `/track-record` page — is the public-facing best-call still real?

### Once a month

- X free-tier post quota (500/month) refills monthly
- Birdeye API plan (if you're on a paid tier)
- Helius plan (currently free tier with 1M credits/mo)

---

## Recovery procedures (when red)

### Birdeye 🔴 "CU limit exceeded"

This is the most common red. Two options:

1. **Wait for UTC midnight** — daily CU resets automatically. Trending features
   restore. Cluster/stealth/elite signals were not affected anyway (different
   endpoint, separate budget).
2. **Rotate the key** — get a new free Birdeye key at <https://bds.birdeye.so>,
   then in Vercel dashboard: Settings → Environment Variables → edit
   `BIRDEYE_API_KEY`, paste new value, redeploy.

The detect-signals cron sends you a TG message titled "⚠️ Birdeye credits likely
exhausted" if `lastTradeMinAgo > 120`, which only happens if **trade ingestion**
also stalls (not just trending). The alert goes to `TELEGRAM_ADMIN_CHAT_ID`
only (not the subscriber broadcast).

### Setting up `TELEGRAM_ADMIN_CHAT_ID`

The CU exhaustion alert is silently suppressed if this env var isn't set. To
receive admin-only ops alerts:

1. Open Telegram and DM <https://t.me/userinfobot> — it replies with your
   numeric `Id`. That's your chat_id.
2. In Vercel dashboard → Settings → Environment Variables, add
   `TELEGRAM_ADMIN_CHAT_ID` = `<your numeric id>` (Production).
3. Redeploy (any push to main works) so the new env propagates.

Verify by checking the dashboard — the "Admin alert routing" row should go
🟢 once the var is set.

### Signal detection 🔴 "Last signal > 4h ago"

Likely either:
- **Score drought** (everything below threshold) — temporary, market quiet. The
  default is `SIGNAL_MIN_SCORE=30` after today's tuning. To loosen further,
  set the env var to 25 in Vercel.
- **Hetzner cron not firing** — SSH to VPS, run:
  ```
  cat /etc/cron.d/sms-worker
  tail -50 /var/log/sms-detect.log
  systemctl status cron
  ```
- **DB write failure** — system-check would flag PostgREST 🔴

### Telegram 🔴 "TELEGRAM_BOT_TOKEN missing"

Bot token rotated or removed from Vercel env. Re-add via Vercel dashboard.
Subscribers list (`subscriptions` table) survives across token changes.

### X / Twitter 🔴 "No tokens"

OAuth tokens expired and refresh failed. Re-auth flow:
1. Open <https://smart-money-sol.vercel.app/api/x/oauth/start>
2. Sign in to `@Smart_MoneySol`
3. Tokens save to `app_state.x_tokens` automatically

### Wallet poller 🔴 "Last poll > 1h ago"

Hetzner VPS issue (the poll-wallets worker runs entirely on the VPS, not Vercel).
SSH and check:
```
pm2 list
tail -50 /var/log/sms-poll.log
df -h            # disk full?
free -m          # memory pressure?
```

---

## What's NOT auto-monitored from this environment

You need SSH to the Hetzner box to verify these:

- `cron` daemon is alive
- `pm2` workers are running
- `/etc/cron.d/sms-worker` has all expected entries
- VPS disk space and memory
- Log files aren't filling up

If you ever notice the dashboard goes red on multiple subsystems at once, that's
the cue to SSH in. A single red is usually just an upstream API hiccup.

---

## TL;DR for "is it safe to walk away right now"

Yes. As of 2026-05-12 23:30 UTC, after the threshold tune-down and heartbeat
additions:

- Signal flow: confirmed 7 in last 1h, 24 in last 24h, 372 in last 7d
- 9 Telegram subscribers will receive every cluster/stealth/elite signal
- X auto-posts on score ≥ 60 (cap 8/day, ~250/month budget left)
- DexScreener fallback active when Birdeye's stale
- Hetzner cron runs everything independent of Vercel deploys
- Built-in TG alert wakes you if trade ingest drops > 2 hours

The dashboard URL is the one thing to bookmark. Everything else is either
self-healing or alerts you when it isn't.
