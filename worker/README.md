# Worker — VPS-side cron logic

These scripts run on your Hetzner box (or any VPS) instead of inside Vercel functions.
They hit Supabase + Birdeye directly, no Vercel involved, no 60s function timeout.

## Why move from Vercel?

Vercel function pages timeout at 60-90s. As the wallet pool grew (500+, then 700+),
`/api/cron/poll-wallets` started consistently hitting that ceiling. Running the
same logic on a VPS — long-lived process, no artificial timeout — fixes it.

## Setup

```bash
# On your VPS (assumes Node 20+ already installed)
cd ~/path/to/smart-money-signals
git pull
npm install

# Configure
cp worker/.env.example worker/.env
# edit worker/.env with your real values
```

Required env vars in `worker/.env`:
- `BIRDEYE_API_KEY` — same key as Vercel
- `SUPABASE_URL` — `https://xxxxx.supabase.co`
- `SUPABASE_SERVICE_KEY` — service role key (writes)

## Running

### Manual one-shot

```bash
npx tsx worker/poll-wallets.ts
```

### Cron (every 5 min)

Add to your VPS crontab (`crontab -e`):

```cron
*/5 * * * * cd /home/youruser/smart-money-signals && /usr/bin/npx tsx worker/poll-wallets.ts >> /var/log/sms-poll.log 2>&1
```

### PM2 (if you already use it)

```bash
pm2 start --name sms-poll-wallets --cron "*/5 * * * *" --no-autorestart \
  npx -- tsx worker/poll-wallets.ts
pm2 save
```

## What each worker does

### `poll-wallets.ts`

- Picks 20 wallets that haven't been polled in 10+ min (priority: PROVEN_ALPHA / ELITE / STRONG first)
- Fetches their last 100 trades from Birdeye
- Inserts new trades into `trades` table (idempotent via unique constraint)
- Recomputes 30d realized PnL + win rate per wallet
- Recomputes global rank
- Exits cleanly. Run via cron every 5 min.

Replaces `/api/cron/poll-wallets` (Vercel route still exists, can be left as fallback).

## Troubleshooting

**"BIRDEYE_API_KEY not set"** → check `worker/.env` exists and has the key.

**"trader endpoint 401"** → Birdeye key is dead or rate-limited. Rotate to a backup.

**Supabase "fetch failed" / network errors** → confirm `SUPABASE_URL` and service key are correct.

**Long runtime (>2 min)** → Birdeye is slow or wallet pool is big. Reduce
`POLL_BATCH_SIZE` to 10 or run more frequently with smaller batches.

## Disabling Vercel-side cron

Once the VPS poller is running reliably, you can rotate `CRON_SECRET` so the
old external cron-job.org service stops hitting Vercel. The Vercel route handler
still works (you can keep it as a manual fallback) but won't be called automatically.
