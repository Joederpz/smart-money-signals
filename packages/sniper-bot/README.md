# @smartmoney/sniper-bot

Reference sniper bot that copies [Smart Money Signals](https://smart-money-sol.vercel.app) with a disciplined TP/SL exit strategy.

**~250 lines of TypeScript. Simulation by default. Live mode requires explicit opt-in.**

## What it does

1. Polls the Smart Money Signals public API every 20s for new signals
2. Filters by score + kind (defaults match what the dashboard claims as quality)
3. Opens a paper position (or real Jupiter swap if `LIVE=true`)
4. Monitors price and exits when **any** of these hits:
   - **Take-profit: +50%** (matches BacktestSimulator default)
   - **Stop-loss: −20%** (matches BacktestSimulator default)
   - **Time-out: 4 hours** (memecoins decay fast — don't hold the round trip)
5. Logs every action to console + an append-only `trades.jsonl` audit file

This is the *exact* strategy the `/track-record` page is reporting receipts on. Run it for a week and compare your trades against the public hit rate.

## Install + run

```bash
npm install -g @smartmoney/sniper-bot   # or: git clone the repo and use locally
cp .env.example .env                     # edit if you want to tune anything
sms-sniper                               # starts in simulation mode
```

You'll see live log lines like:

```
[12:03:14] 🚨 NEW SIGNAL #2401  $WIF  stealth  score 78  → opening $100 position @ $0.000124
[12:03:14] 📝 SIM BUY  $WIF  0.806K tokens  entry $0.000124
[12:14:52] 🟢 TP HIT   $WIF  +52.4%  → exit @ $0.000189
[12:14:52] 📝 SIM SELL $WIF  P&L +$52.40  (held 11m)
```

## Configuration

All in `.env`. Defaults shown in `.env.example`.

| variable | default | meaning |
|---|---|---|
| `TP_PCT` | `50` | Take-profit threshold (%) |
| `SL_PCT` | `20` | Stop-loss threshold (%) |
| `MAX_HOLD_MIN` | `240` | Force-exit after this many minutes |
| `STAKE_USD` | `100` | Notional per signal |
| `MIN_SCORE` | `60` | Skip signals below this score |
| `COPY_KINDS` | `buy,elite,stealth,graduation` | Signal kinds to act on |
| `POLL_INTERVAL_SEC` | `20` | How often to check for new signals |
| `LIVE` | `false` | **Must be `true` for real swaps** |
| `WALLET_SECRET_KEY` | _(empty)_ | Base58 secret key, required when `LIVE=true` |
| `SOLANA_RPC_URL` | mainnet-beta | RPC endpoint |

## Simulation mode (default)

No wallet, no Solana RPC, no real money. The bot:
- Tracks paper positions in `data/positions.json`
- Logs every buy/sell action to `data/trades.jsonl`
- Reports running P&L on each exit

Use this for at least a few days to verify the strategy + your config before going live.

## Live mode (`LIVE=true`)

> ⚠️ **You can lose your entire wallet balance.** Memecoins go to zero. The
> bot will swap every qualifying signal, and a stop-loss does not prevent
> rug pulls (which can drop −95% in one block, faster than any exit can fire).

Live mode swaps via [Jupiter](https://jup.ag) aggregator. To enable:

1. **Create a dedicated bot wallet** (never use your main):
   ```bash
   solana-keygen new --no-bip39-passphrase --outfile bot-wallet.json
   ```
2. **Fund it lightly** — start with whatever you'd be OK losing entirely (e.g., 1 SOL).
3. **Set in `.env`:**
   ```bash
   LIVE=true
   WALLET_SECRET_KEY=<base58-secret-from-the-keypair-file>
   SOLANA_RPC_URL=<your-paid-RPC-or-Helius-URL>
   ```
4. **Re-read this README. Especially this section.**
5. Run it. The first line of every session is a 3-second countdown for you to ctrl-C if you didn't mean to start live.

The bot will refuse to start if `LIVE=true` and `WALLET_SECRET_KEY` is missing or malformed.

## What it does NOT do

- **No DEX picking.** Uses Jupiter's aggregator — Jupiter routes to whichever pool has best execution.
- **No MEV protection.** For that, use [Jito bundles](https://docs.jito.wtf/) (paid).
- **No retries on failed swaps.** If a swap fails, it's logged and skipped — your config stake doesn't get deployed for that signal.
- **No portfolio caps.** A user with 10 signals/day at $100 stake should expect up to $1000 deployed simultaneously. Manage your wallet size accordingly.
- **No reentry on stop-out.** Once a signal exits via SL, it stays out — same address won't re-buy even if a new signal fires later.

## What it proves

Running this for a week is the most rigorous test of our claim: *"these signals have edge, even with a simple disciplined exit."* If the bot's realized P&L matches the BacktestSimulator's claim on /track-record, the claim holds. If it doesn't, it's a real-world wake-up call.

That's the point — the bot **is** the audit.

## Disclaimer

Not financial advice. The bot is provided as-is. The author and Smart Money Signals are not responsible for any losses. Memecoins are extremely high-risk; do not run live mode with money you can't afford to lose entirely.

## License

MIT — see `LICENSE`.
