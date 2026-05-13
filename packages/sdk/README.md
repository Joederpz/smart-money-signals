# @smartmoney/sdk

Official TypeScript SDK for the [Smart Money Signals](https://smart-money-sol.vercel.app) API — real-time alerts when 2+ elite Solana wallets cluster-buy the same token. Powered by [Birdeye](https://bds.birdeye.so).

- Zero runtime dependencies
- Works in Node 18+, browsers, Deno, and edge runtimes (Cloudflare Workers, Vercel Edge)
- Full TypeScript types match the live API contract
- No API key required for read access (60 req/min/IP)

## Install

```bash
npm install @smartmoney/sdk
# or: pnpm add @smartmoney/sdk
# or: yarn add @smartmoney/sdk
```

## Quick start

```ts
import { SmartMoney } from "@smartmoney/sdk";

const sms = new SmartMoney();

// Last 10 stealth-accumulation signals
const { data } = await sms.signals.list({ kind: "stealth", limit: 10 });

for (const sig of data) {
  console.log(
    `${sig.token.symbol.padEnd(10)} score ${sig.score} · peak ${sig.performance.peak_pct ?? "—"}%`
  );
}
```

## API

### `new SmartMoney(options?)`

| option       | type            | default                                        |
| ------------ | --------------- | ---------------------------------------------- |
| `baseUrl`    | `string`        | `"https://smart-money-sol.vercel.app"`         |
| `fetch`      | `typeof fetch`  | `globalThis.fetch`                             |
| `userAgent`  | `string`        | _(none — set this to identify your app in our logs)_ |

### `sms.signals.list(params?)`

List recent signals, newest first.

```ts
await sms.signals.list({
  kind: "stealth",       // buy | sell | stealth | graduation | bleed | elite
  minScore: 60,
  limit: 50,
  offset: 0,
  since: new Date(Date.now() - 24 * 3600 * 1000), // last 24h
  token: "So111111…"     // optional mint filter
});
```

### `sms.signals.iterate(params?)`

Async iterator that pages through results automatically.

```ts
for await (const sig of sms.signals.iterate({ kind: "stealth" })) {
  console.log(sig.token.symbol, sig.performance.peak_pct);
}
```

### `sms.stats({ days })`

7-day default aggregate stats: total signals, hit rate, top calls.

```ts
const stats = await sms.stats({ days: 30 });
console.log(`Hit rate: ${stats.tracking.hit_rate_pct}%`);
console.log(`Best call: $${stats.best_call?.symbol} +${stats.best_call?.peak_pct}%`);
```

### `sms.backtest(params?)`

Replay historical signals as an equal-weight portfolio.

```ts
const bt = await sms.backtest({
  strategy: "stealth",   // all | cluster | elite | stealth | graduation | bleed
  days: 30,
  minScore: 50,
  stakeUsd: 100
});

console.log(`Stealth strategy: $${bt.portfolio.invested_total_usd} → $${bt.portfolio.peak_value_usd} at peak`);
console.log(`Hit rate ${bt.hit_rate_pct}%, p95 peak ${bt.peak_pct.p95}%`);
```

### `sms.health()`

Pipeline health check.

```ts
const h = await sms.health();
if (h.status !== "ok") console.error("SMS degraded:", h.pipeline);
```

## Examples

### Pipe stealth signals into your Discord webhook

```ts
import { SmartMoney } from "@smartmoney/sdk";

const sms = new SmartMoney();
const seen = new Set<number>();

setInterval(async () => {
  const { data } = await sms.signals.list({ kind: "stealth", limit: 5 });
  for (const sig of data) {
    if (seen.has(sig.id)) continue;
    seen.add(sig.id);
    await fetch(process.env.DISCORD_WEBHOOK!, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: `🦅 STEALTH: $${sig.token.symbol} · score ${sig.score} · ${sig.url}`
      })
    });
  }
}, 30_000);
```

### Power a Telegram bot

```ts
import { SmartMoney } from "@smartmoney/sdk";
import TelegramBot from "node-telegram-bot-api";

const sms = new SmartMoney();
const bot = new TelegramBot(process.env.TG_TOKEN!, { polling: true });

bot.onText(/\/top/, async (msg) => {
  const stats = await sms.stats({ days: 7 });
  bot.sendMessage(
    msg.chat.id,
    `7-day best: $${stats.best_call?.symbol} +${stats.best_call?.peak_pct}%`
  );
});
```

### Use in the browser

```html
<script type="module">
  import { SmartMoney } from "https://esm.sh/@smartmoney/sdk";
  const sms = new SmartMoney();
  const { data } = await sms.signals.list({ limit: 5 });
  document.body.innerText = data.map((s) => s.token.symbol).join(" · ");
</script>
```

## Rate limits

The public API allows **60 requests/minute per IP**. The SDK does not retry on 429 — handle that case in your code, or upgrade to a paid plan when one launches.

## Versioning

This SDK targets `/api/v1`. Breaking changes to the API path will be a SDK major-version bump.

## Attribution requirement

The Smart Money Signals API is built on top of [Birdeye Data API](https://bds.birdeye.so).
Token metadata fields in our response (`meta.liquidity_usd`, `meta.market_cap_usd`,
`meta.volume_24h_usd`, `meta.holder_count`) are point-in-time snapshots sourced from
Birdeye. All other fields are SMS's own derived analytics.

**If you build anything on top of this SDK** — bot, dashboard, embed, research tool —
please display attribution prominently in your UI:

```
Powered by Smart Money Signals · Built on Birdeye Data API
```

Link back to <https://bds.birdeye.so> wherever you display Birdeye-sourced fields.
Required if you redistribute any portion of our payload.

## License

MIT — see `LICENSE`.

## Links

- Live dashboard: <https://smart-money-sol.vercel.app>
- API reference: <https://smart-money-sol.vercel.app/api-docs>
- Status page: <https://smart-money-sol.vercel.app/status>
- GitHub: <https://github.com/Joederpz/smart-money-signals>
- Birdeye Data API: <https://bds.birdeye.so>
