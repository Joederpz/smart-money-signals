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
git clone https://github.com/Joederpz/smart-money-signals.git
cd smart-money-signals/packages/sdk && npm install && npm run build   # the bot uses this SDK
cd ../sniper-bot && npm install
cp .env.example .env                     # edit if you want to tune anything
npm run dev                              # starts in simulation mode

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

To keep it running on a small cloud server, in simulation, with the dashboard on your phone, see [deploy/README.md](deploy/README.md).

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
| `SAFETY_CHECKS` | `true` | Free rug checks before every buy. `false` is sim-only |
| `MIN_LIQUIDITY_USD` | `5000` | Skip tokens whose biggest pool holds less than this. `0` turns the liquidity check off |
| `ALLOW_MINT_AUTHORITY` | `false` | Buy tokens whose creator can still mint more |
| `ALLOW_FREEZE_AUTHORITY` | `false` | Buy tokens whose creator can freeze holders (or pause transfers) |
| `WALLET_LEARNING` | `true` | Standalone mode: weight signals by each wallet's track record |
| `WALLET_SCORE_HORIZON_MIN` | `60` | How long after a buy it's checked |
| `WALLET_WIN_PCT` | `10` | A checked buy is a win if the price is up at least this much |
| `SCORE_HALF_LIFE_MIN` | `30` | A buy this many minutes old counts half as much in the score. `0` = no decay |
| `MAX_CHASE_PCT` | `40` | Skip a signal already this % above the smart wallets' entry. `0` = off |
| `FOLLOW_SMART_EXITS` | `true` | Standalone mode: sell when the wallets that triggered the buy sell |
| `SMART_EXIT_FRACTION` | `0.5` | Share of those wallets that must sell first |
| `STAKE_SCALING` | `true` | Scale the stake with the score |
| `STAKE_MIN_MULT` / `STAKE_MAX_MULT` | `0.5` / `1.5` | Stake at `MIN_SCORE` and at 100, as multiples of `STAKE_USD` |
| `MAX_OPEN_POSITIONS` | `10` | Most positions open at once, per strategy. `0` = no cap |
| `DAILY_LOSS_LIMIT_USD` | `5 × STAKE_USD` | Stop buying for the rest of the UTC day after this much realized loss, per strategy. `0` = off |
| `CREATOR_CHECKS` | `true` | Look up who launched each token, for the two caps below and the replay |
| `MAX_PER_CREATOR` | `1` | Most open positions from one creator, per strategy. `0` = no cap |
| `CREATOR_BAN_LOSSES` | `2` | Skip a creator's tokens once this many of them lost money and they lost more often than they won. `0` = off |
| `TAKE_PROFIT_LADDER` | `50:25,100:25` | Sell part of a winner on the way up: `gain:percent` steps, percent of the original position. `off` = off |
| `BREAKEVEN_AFTER_PARTIAL` | `true` | After a partial sell, sell the rest if the price falls back to the entry |
| `VOL_STOPS` | `false` | Size each position's stop-loss and trailing stop to the token's typical hourly move |
| `VOL_SL_MULT` / `SL_MIN_PCT` / `SL_MAX_PCT` | `0.5` / `10` / `40` | Stop-loss = multiplier × hourly move, kept within the bounds |
| `VOL_TRAIL_MULT` / `TRAIL_MIN_PCT` / `TRAIL_MAX_PCT` | `0.5` / `10` / `40` | Trailing stop, the same way |
| `VOL_SIZING` | `false` | Give tokens that swing more a smaller stake, so each trade risks about the same |
| `VOL_SIZE_MIN_MULT` | `0.25` | Smallest stake volatility sizing may give, as a share of the normal stake |
| `FLOW_FILTER` | `false` | Skip a buy when sellers dominate the token's recent trades |
| `MAX_SELL_SHARE` / `FLOW_MIN_TXNS` | `60` / `20` | Sellers' share of trades (percent) above which to skip, and the fewest trades a window needs to count |
| `DASHBOARD` | `false` | Serve a read-only, password-protected dashboard you can open in a browser |
| `DASHBOARD_PASSWORD` | none | Required with `DASHBOARD=true`, 12+ characters |
| `DASHBOARD_HOST` / `DASHBOARD_PORT` | `127.0.0.1` / `8787` | Where it listens. `127.0.0.1` = this computer only; `0.0.0.0` = other devices too |
| `RECORD` | `true` | Save signals, smart-wallet trades and price samples to `DATA_DIR/record/` for `npm run replay` |
| `RECORD_SAMPLE_SEC` | `60` | Seconds between price samples per watched token (5 or more) |
| `RECORD_WATCH_MIN` | `MAX_HOLD_MIN` | Minutes to keep sampling a token after its signal |
| `RECORD_MAX_WATCH` | `50` | Most tokens sampled at once; when full, new signals are recorded but not sampled |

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

### Smarter guesses: track records, recency and rug checks

The score used to be a fixed formula: almost any two tracked wallets buying the same token within an hour scored over 60, however old the buys were and however those wallets had done before. Three free changes make it an educated guess instead:

- **Track records** (standalone mode, `WALLET_LEARNING`). Every buy a tracked wallet makes is checked again `WALLET_SCORE_HORIZON_MIN` later (default 60 minutes). If the token is up at least `WALLET_WIN_PCT` (default 10%), it's a win for that wallet. The win rate is smoothed as `(wins + 1) / (checked + 2)` so a few lucky or unlucky trades don't swing it, then turned into a weight from 0.5 to 1.5 that multiplies the signal's score. A wallet with no history counts as 1.0, so nothing changes until the bot has learned something. It checks every buy, not only the ones it copied, so a wallet that's been marked down can earn its way back. The record lives in `DATA_DIR/wallet-stats.json`, survives restarts and works in sim mode, so a week of paper trading builds it up before you go live. Every 5 minutes the log shows how many wallets have a record and the best ones. A token with no price left at check time is dropped rather than counted as a loss, because the bot can't tell a rug from a token DexScreener never listed.
- **Recency.** A cluster's score now fades with the age of its first buy: half at `SCORE_HALF_LIFE_MIN` (30 minutes), a quarter at 60. A lone elite buy keeps 75% of its score at one half-life. Fresh signals score as before.
- **Rug checks** (every mode, `SAFETY_CHECKS`). Before every buy the bot reads the token's mint with one `getAccountInfo` call and its pools with one DexScreener call, and skips the token if the creator can freeze holders or mint more, if it's a Token-2022 token with a permanent delegate, a transfer hook, a transfer fee (or an authority that can add one), non-transferable tokens, accounts frozen by default or a pause switch, or if its biggest pool holds less than `MIN_LIQUIDITY_USD`. A token DexScreener has no pool for is skipped too, because the bot couldn't price it to manage the exit. If the RPC can't be reached, the token is skipped: "couldn't check" isn't "safe". Skips show in the log and as `skipped_unsafe` in `trades.jsonl`.

These catch the usual rug setups, not all of them: the bot doesn't check how concentrated the supply is, whether the pool's liquidity is locked, or who's behind the token. Each check costs one RPC request per signal, well within a free plan.

### Trade management: entries, exits and sizing

- **Don't chase.** Before buying, the bot compares the current price with what the smart wallets paid (their volume-weighted average entry in standalone mode, the site's price at signal in SDK mode). If it's already more than `MAX_CHASE_PCT` (40%) higher, most of the move they were early to is gone, so it skips the signal (`skipped_chase` in `trades.jsonl`).
- **Follow them out** (standalone mode). Each position remembers the wallets that triggered it. Once `SMART_EXIT_FRACTION` (half) of them have sold the token, the bot sells too, before TP, stop-loss or timeout would (`smart_exit`). If that many have already sold before the bot gets in, it doesn't buy (`skipped_smart_sold`). The bot only sees sells it heard about since it started, because the trade buffer lives in memory.
- **Size by conviction.** The stake runs from `STAKE_MIN_MULT` × `STAKE_USD` for a signal just at `MIN_SCORE` to `STAKE_MAX_MULT` × for a score of 100. With the defaults that's $50 to $150 on a $100 stake. The score already includes the wallets' track records and how fresh the buys are, so stronger evidence gets more money.
- **Risk caps.** At most `MAX_OPEN_POSITIONS` (10) per strategy at once (`skipped_cap`). Once a strategy's realized losses since 00:00 UTC reach `DAILY_LOSS_LIMIT_USD` (5 × `STAKE_USD`), it stops opening positions until the next UTC day (`skipped_daily_loss`). Open positions keep being managed either way. The day's total is rebuilt from `trades.jsonl` on restart.
- **Watch the creator** (`CREATOR_CHECKS`, on). Meme coin creators often launch token after token, and one who rugged the last two is likely to rug the next. Before buying, the bot finds the wallet that paid for the token's first transaction (two or more free RPC calls, cached) and skips the token when it already holds `MAX_PER_CREATOR` (1) of that creator's tokens (`skipped_creator_cap`), so one dump can't hit several positions at once, or when `CREATOR_BAN_LOSSES` (2) of that creator's tokens lost money and they lost more often than they won (`skipped_creator`). The tally is rebuilt from `trades.jsonl` on restart. Treat the creator as a strong hint, not proof: a launchpad or bot can pay for the first transaction, and a token with more than 3,000 transactions is too old to look up, so its creator stays unknown and never blocks a buy. The recorder saves the creator too, so `npm run replay -- --max-per-creator off,1,2 --creator-ban off,2,3` shows whether the caps would have helped.
- **Take profits on the way up.** `TAKE_PROFIT_LADDER` sells slices of a winner at set gains: by default 25% of the original position at +50% and another 25% at +100%, logged as `partial` in `trades.jsonl`. The other half rides on the strategy's own exits, so hybrid can still catch a big run. If the price jumps past several steps between checks, they sell together. Once any slice has sold, `BREAKEVEN_AFTER_PARTIAL` sells the rest if the price falls back to the entry (`breakeven`), so a trade that was up 50% can't end as a loss. The `close` event's `realized_usd` is the whole trade, partial sells included; `final_leg_usd` is the last sell alone.

  With the default `fixed` exit at +50%, only steps below +50% ever fire, because the whole position is sold there. Example from an offline sim run with a $150 stake on a token that went to +60%, +110% and back to +50%: hybrid without the ladder made $75; with it, $101.25. When the same token went to +60% and then fell to -10%, hybrid with the ladder closed at +$11.25 instead of still holding at a loss.
- **Stops sized to the token** (`VOL_STOPS=true`). A 20% stop is noise for a token that swings 80% an hour and loose for one that swings 10%. Before each buy the bot reads the most liquid pool's 5-minute, 1-hour and 6-hour price changes from DexScreener, scales each to one hour (5m × √12, 6h ÷ √6) and takes the largest as the token's typical hourly move. The stop-loss is `VOL_SL_MULT` × that move, kept between `SL_MIN_PCT` and `SL_MAX_PCT`; the hybrid trailing stop works the same with the `TRAIL_` settings. The stops are fixed at entry and saved with the position. If DexScreener has no data, the position uses `SL_PCT` and `TRAIL_PCT`. It's off by default because it hasn't been backtested; with it off, the `open` line in the log and `trades.jsonl` (`vol_sl_pct`, `vol_trail_pct`, `vol_1h_pct`) still show what it would have used, so a sim run shows how often it would have changed the outcome.
- **Size to the token's swings** (`VOL_SIZING=true`). Equal stakes take very different risks: $150 with a 40% stop can lose $60, the same $150 with a 10% stop only $15. With this on, each stake is multiplied by `SL_PCT` over the token's volatility stop (worked out as above, whether or not `VOL_STOPS` is on), so a token swinging 80% an hour gets half the money of one swinging 40%. It never goes below `VOL_SIZE_MIN_MULT` × the stake or above the ceiling your stake settings already set (`STAKE_USD × STAKE_MAX_MULT`, or `STAKE_USD` with `STAKE_SCALING=false`), so it can shrink a stake but never spend more than you'd allowed. Tokens without DexScreener data keep the normal stake. Off by default; the `open` line and `trades.jsonl` (`vol_sized_stake_usd`) show what it would have used, and `npm run replay -- --vol-sizing off,on` compares the two on recorded days.
- **Don't buy into selling** (`FLOW_FILTER=true`). Smart wallets sometimes buy just as everyone else is heading for the exit. Before each buy the bot reads the main pool's buy and sell counts from DexScreener (free) and skips the token when sellers made more than `MAX_SELL_SHARE` percent of its trades in the last 5 minutes, or in the last hour when the 5 minutes had fewer than `FLOW_MIN_TXNS` trades. With too few trades in both, it doesn't judge. It's off by default because it hasn't been backtested: the `open` line in the log and `trades.jsonl` (`sell_share_pct`) show the share either way, and the recorder saves the counts so `npm run replay -- --max-sell off,50,60,70` can tell you whether it would have helped.

### Watch it from your phone (`DASHBOARD=true`)

The bot can serve a small dashboard page: sim or live, whether the wallet feed is up, today's and all-time P&L per strategy with win rate, a realized-profit chart, open positions with their live P&L, stop and time held, the last 25 buys, sells and skips, and why signals were skipped. It refreshes every 5 seconds and looks right on a phone.

It is read only: there is no button or endpoint that trades, changes a setting or shows a key or wallet address. Every request needs `DASHBOARD_PASSWORD` (the browser asks; any user name), and ten wrong tries lock that address out for ten minutes.

```bash
DASHBOARD=true DASHBOARD_PASSWORD='pick-a-long-one' npm run dev
# then open http://localhost:8787 on the same computer
```

To open it on your phone, the phone has to reach the computer the bot runs on. Two ways, both free:

- **Anywhere, private (recommended):** install [Tailscale](https://tailscale.com) on the computer and the phone and sign in to both with the same account (the Personal plan is free for non-commercial use). Set `DASHBOARD_HOST=0.0.0.0` and open `http://<computer's Tailscale name>:8787` on the phone. Tailscale encrypts the connection and only your own devices can reach it.
- **Home Wi-Fi only:** set `DASHBOARD_HOST=0.0.0.0` and open `http://<computer's local IP>:8787` on the phone while it's on the same Wi-Fi. The connection isn't encrypted, so only do this on a network you trust.

On Windows with WSL 2, Windows doesn't pass outside connections into WSL by default. On Windows 11 22H2 or later, add `networkingMode=mirrored` under `[wsl2]` in `%UserProfile%\.wslconfig`, run `wsl --shutdown`, and allow the port through the Hyper-V firewall from an admin PowerShell: `New-NetFirewallHyperVRule -Name SniperDashboard -DisplayName "Sniper bot dashboard" -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts 8787`. Microsoft's [WSL networking guide](https://learn.microsoft.com/windows/wsl/networking) also covers the older port-proxy way.

Don't forward the port on your router or put it on the open internet: the page has a password but no HTTPS of its own. The dashboard runs inside the bot, so it's there only while the bot is running and the computer is awake.

### Replay: tune the settings on what the bot saw

Every run records what it sees to `DATA_DIR/record/` (one JSON line per signal, smart-wallet trade and price sample, a file per UTC day). Nothing leaves your machine and nothing is traded. After a few days of sim or live running, replay those days against other settings:

```bash
npm run replay                                   # your current settings
npm run replay -- --tp 50,80,120 --sl 15,20,30   # every combination
npm run replay -- --strategy fixed,hybrid --ladder "off;50:25,100:25;30:30" --top 10
npm run replay -- --walk-forward --tp 30,50,80 --sl 15,25   # is the tuning real?
```

Each flag takes a comma list of values to try (`--ladder` alternatives are separated by `;`): `--strategy`, `--min-score`, `--tp`, `--sl`, `--trail`, `--trail-after`, `--max-hold`, `--ladder`, `--breakeven`, `--chase`, `--smart-exit`, `--vol-stops`, `--vol-sizing`, `--max-per-creator`, `--creator-ban`, `--max-sell` (a percent, or `off`), `--flow-min-txns`. `--cost 1` (the default) charges 1% slippage and fees each way, `--include-unsafe` also trades signals the rug check flagged, and a path argument replays other files. The table shows trades, win rate, total and percent return, the worst trade and the deepest drawdown for each combination, best first, with your current settings marked. The exit rules are the same code the bot runs, so a replay of your current settings at `--cost 0` matches what the sim did.

Read the results with care: price samples are a minute apart by default, so a replay sees a stop or target a little late; a small sample flatters whatever fits it; and picking the best of many combinations on the same days overfits. Prefer settings that do well across several separate days to the single best row, and check them with a walk-forward first.

**Walk-forward** (`--walk-forward`) checks whether tuning works at all. For each recorded day it picks the best combination using only the days before it, then trades that day with the pick. It prints each day's pick and result, the total on days the tuning hadn't seen next to your current settings, the best single combination in hindsight (the number overfitting chases), and how often the same pick won. If the picks don't beat your current settings on unseen days, the top rows of a plain replay are probably luck. `--train-days N` tunes on only the N days before each test day (default: all earlier days), and `--min-trades N` ignores combinations with fewer training trades (default 1). It needs signals on at least two UTC days, and five or more before the answer means much.

## What it does NOT do

- **No DEX picking.** Uses Jupiter's aggregator — Jupiter routes to whichever pool has best execution.
- **No MEV protection.** For that, use [Jito bundles](https://docs.jito.wtf/) (paid).
- **No retries on failed buys.** If a buy fails, it's logged and skipped — your config stake doesn't get deployed for that signal. Failed **sells** are retried on the next tick with doubled slippage (up to `SELL_SLIPPAGE_MAX_BPS`).
- **No wallet-level exposure cap.** `MAX_OPEN_POSITIONS` limits how many positions are open, not how much SOL they use: 10 positions at up to 1.5 × `STAKE_USD` can be $1,500 on a $100 stake. Size your wallet accordingly.
- **No reentry on stop-out.** Once a signal exits via SL, it stays out — same address won't re-buy even if a new signal fires later.

## What it proves

Running this for a week is the most rigorous test of our claim: *"these signals have edge, even with a simple disciplined exit."* If the bot's realized P&L matches the BacktestSimulator's claim on /track-record, the claim holds. If it doesn't, it's a real-world wake-up call.

That's the point — the bot **is** the audit.

## Disclaimer

Not financial advice. The bot is provided as-is. The author and Smart Money Signals are not responsible for any losses. Memecoins are extremely high-risk; do not run live mode with money you can't afford to lose entirely.

## License

MIT — see `LICENSE`.
