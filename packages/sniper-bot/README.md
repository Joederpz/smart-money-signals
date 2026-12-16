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

# in another shell, at any time:
npm run status                           # one-shot dashboard of open positions + P&L
```

You'll see live log lines like:

```
[12:03:14] 🚨 NEW SIGNAL #2401  $WIF  stealth  score 78  → opening $100 position @ $0.000124
[12:03:14] 📝 SIM BUY  $WIF  0.806K tokens  entry $0.000124
[12:14:52] 🟢 TP HIT   $WIF  +52.4%  → exit @ $0.000189
[12:14:52] 📝 SIM SELL $WIF  P&L +$52.40  (held 11m)
```

## Strategies

Set `STRATEGY` in `.env` to choose:

| value | behavior |
|---|---|
| `fixed` | Exit at TP `+50%` or SL `-20%`. Matches BacktestSimulator default. Simple, predictable. |
| `hybrid` | Standard SL `-20%` until peak reaches `+TP_TRAIL_AFTER` (default `+100%`). Then switches to trailing stop `TRAIL_PCT` (default `20%`) from highest observed price, with `+TP_TRAIL_AFTER` as a hard floor. Captures the monster runs that fixed TP truncates. |
| `both` | **SIM ONLY.** Runs both strategies in parallel — opens two virtual positions per signal, tracks each independently, prints a strategy P&L scoreboard every 30 min. Default for new installs so you can A/B in real conditions before going live. |

**Backtest on 219 signals (score ≥ 60):**

```
Fixed TP=50/SL=20     →  +$3,269   (+14.9%/trade)
Hybrid TP=100/Trail=20 → +$53,287  (+243%/trade)   ← 15× better
```

The gap comes from a few monster signals ($ALIEN BOY peaked +29,118%) that fixed TP caps at +50%. Hybrid rides them and trails out near the top. Real-world drag from slippage on dumps is ~30%, so realistic hybrid expectation is still ~+150%/trade. Worth running `both` for a week before picking.

## Configuration

All in `.env`. Defaults shown in `.env.example`.

| variable | default | meaning |
|---|---|---|
| `STRATEGY` | `both` | `fixed`, `hybrid`, or `both` (sim only) |
| `TP_PCT` | `50` | Take-profit threshold for fixed strategy |
| `SL_PCT` | `20` | Stop-loss threshold |
| `TP_TRAIL_AFTER` | `100` | Hybrid: peak threshold to activate trailing |
| `TRAIL_PCT` | `20` | Hybrid: % drop from peak that triggers exit |
| `MAX_HOLD_MIN` | `240` | Force-exit after this many minutes |
| `STAKE_USD` | `100` | Notional per signal |
| `MIN_SCORE` | `60` | Skip signals below this score |
| `COPY_KINDS` | `buy,elite,stealth,graduation` | Signal kinds to act on |
| `POLL_INTERVAL_SEC` | `20` | How often to check for new signals |
| `LIVE` | `false` | **Must be `true` for real swaps** |
| `WALLET_SECRET_KEY` | _(empty)_ | Base58 secret key, required when `LIVE=true` |
| `SOLANA_RPC_URL` | mainnet-beta | RPC endpoint |
| `JUPITER_API_KEY` | _(empty)_ | Key from portal.jup.ag. Uses api.jup.ag when set; falls back to the deprecated lite API otherwise |
| `BUY_SLIPPAGE_BPS` | `300` | Live buy slippage (100 = 1%) |
| `SELL_SLIPPAGE_BPS` | `500` | Live sell slippage on the first attempt; doubles after each failed attempt |
| `SELL_SLIPPAGE_MAX_BPS` | `2500` | Cap for escalating sell slippage |
| `PRIORITY_LEVEL` | `high` | Jupiter priority fee level: `medium`, `high` or `veryHigh` |
| `PRIORITY_MAX_LAMPORTS` | `1000000` | Max priority fee per swap (lamports) |
| `HTTP_TIMEOUT_MS` | `10000` | Timeout for every outbound HTTP request |
| `WALLET_FEED` | `auto` | Standalone mode trade feed: `rpc` (free websocket), `grpc`, `birdeye`, or `auto` |
| `RPC_WS_URL` | _(from `SOLANA_RPC_URL`)_ | Websocket URL for the free feed |
| `RPC_MAX_RPS` | `3` | Free feed: most `getTransaction` calls per second |
| `GRPC_ENDPOINT` | _(empty)_ | Standalone mode: Yellowstone gRPC URL. Streams the tracked wallets' trades instead of polling Birdeye |
| `GRPC_X_TOKEN` | _(empty)_ | Access token for `GRPC_ENDPOINT`, if your provider uses one |
| `WALLETS_FILE` | _(empty)_ | Standalone mode: local JSON list of wallets to track instead of the site's list |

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

### How live mode keeps its books straight

- **One tick at a time.** A tick never starts while the previous one is still running, so a slow swap can't cause the same token to be bought or sold twice. Ctrl-C waits for the current tick to finish before saving; press it twice to force-quit.
- **Real token amounts.** After each buy the bot reads the mint's actual decimals and how many tokens actually arrived in the wallet, and stores that exact amount for the sell. It never assumes 6 decimals, and it refuses to buy a token whose decimals it can't read.
- **Swaps that land late.** If a confirmation times out but the tokens did arrive (or did leave), the bot records the buy (or closes the sell) instead of losing track of it. If the wallet already holds none of a token it's trying to sell, it closes the position rather than retrying forever.

The bot will refuse to start if `LIVE=true` and `WALLET_SECRET_KEY` is missing or malformed.

### Running for free

Standalone mode needs no paid API. With nothing but a wallet list, the bot watches the wallets over the standard Solana websocket (`WALLET_FEED=rpc`, the default when no gRPC endpoint or Birdeye key is set), prices tokens with DexScreener, and runs detection locally:

```
STANDALONE_MODE=true
WALLETS_FILE=./my-wallets.json        # ["addr1", "addr2", ...] best first
SOLANA_RPC_URL=https://mainnet.helius-rpc.com/?api-key=YOUR_FREE_KEY
```

- **RPC:** the public `api.mainnet-beta.solana.com` works for trying it out, but Solana says it isn't meant for production and it allows about 4 `getTransaction` calls a second. A free Helius key gives 10 requests a second and 1M credits a month. Each trade the wallets make costs one RPC request plus a little websocket data.
- **How it works:** one `logsSubscribe` per wallet tells the bot when a transaction mentioning it confirms, then one `getTransaction` reads its balance changes through the same parser the gRPC stream uses. It's a little slower than gRPC because of the extra request.
- **Websocket:** built into Node 22+. On Node 20, `npm install ws`.
- **What you give up without Birdeye:** stealth detection, and the polling fallback when the feed drops (the feed reconnects on its own).
- **Live mode** still pays Solana network and priority fees on every swap. A Jupiter key from portal.jup.ag is free.

### Streaming wallet trades over gRPC (`GRPC_ENDPOINT`)

In standalone mode the bot normally polls Birdeye for 10 wallets per tick, so with 100 wallets a buy can go unseen for over three minutes, and every poll spends Birdeye credits. With a Yellowstone gRPC endpoint it instead opens one subscription for every confirmed, successful transaction that touches a tracked wallet, and reads the trade straight from the balance changes:

- A trade is one token going in while SOL, wSOL, USDC or USDT goes out (a buy), or the reverse (a sell). Transfers, airdrops, multi-token swaps and trades under $1 are ignored.
- SOL-quoted trades are valued at the SOL/USD price, refreshed every minute. The network fee isn't counted, but rent for a new token account is, so a first buy reads about $0.40 larger than it was.
- Trades go into the same buffer the poller fills, so cluster and elite detection work exactly as before. Token symbols aren't on-chain, so signals from the stream show a shortened address instead.
- The client reconnects by itself and starts again from the live tip (a trade missed during an outage is too old to copy). If the stream stays quiet for 30 seconds and `BIRDEYE_API_KEY` is set, the bot polls Birdeye until it's back.
- Every 5 minutes the log shows how many transactions the stream saw, how many were trades and why the rest were skipped.

Setup: `npm install @triton-one/yellowstone-grpc` (it ships a native binary for Linux, macOS and Windows), then set `STANDALONE_MODE=true`, `GRPC_ENDPOINT` and `GRPC_X_TOKEN`. Some providers cap how many addresses one subscription can watch; keep `WALLET_TOP_N` within your plan's limit.

## What it does NOT do

- **No DEX picking.** Uses Jupiter's aggregator — Jupiter routes to whichever pool has best execution.
- **No MEV protection.** For that, use [Jito bundles](https://docs.jito.wtf/) (paid).
- **No retries on failed buys.** If a buy fails, it's logged and skipped — your config stake doesn't get deployed for that signal. Failed **sells** are retried on the next tick with doubled slippage (up to `SELL_SLIPPAGE_MAX_BPS`).
- **No portfolio caps.** A user with 10 signals/day at $100 stake should expect up to $1000 deployed simultaneously. Manage your wallet size accordingly.
- **No reentry on stop-out.** Once a signal exits via SL, it stays out — same address won't re-buy even if a new signal fires later.

## What it proves

Running this for a week is the most rigorous test of our claim: *"these signals have edge, even with a simple disciplined exit."* If the bot's realized P&L matches the BacktestSimulator's claim on /track-record, the claim holds. If it doesn't, it's a real-world wake-up call.

That's the point — the bot **is** the audit.

## Disclaimer

Not financial advice. The bot is provided as-is. The author and Smart Money Signals are not responsible for any losses. Memecoins are extremely high-risk; do not run live mode with money you can't afford to lose entirely.

## License

MIT — see `LICENSE`.
