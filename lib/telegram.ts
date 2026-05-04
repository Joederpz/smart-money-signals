/**
 * Telegram channel poster. Uses Bot API. Bot must be admin in the channel.
 * Channel id can be -100... numeric id or @channelusername.
 */

const API = "https://api.telegram.org";

export async function tgSend(text: string, opts: { silent?: boolean } = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHANNEL_ID;
  if (!token || !chat) return { ok: false, skipped: true as const };
  const res = await fetch(`${API}/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: chat,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: false,
      disable_notification: !!opts.silent
    })
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, response: json };
}

export function formatSignalMessage(s: {
  token_symbol: string | null;
  token_name: string | null;
  token_address: string;
  score: number;
  buyer_count: number;
  combined_volume_usd: number;
  price_at_signal: number | null;
  meta: any;
}): string {
  const sym = s.token_symbol || s.token_address.slice(0, 6);
  const name = s.token_name || "";
  const price = s.price_at_signal ? `$${s.price_at_signal.toPrecision(4)}` : "?";
  const vol = `$${Math.round(s.combined_volume_usd).toLocaleString()}`;
  const liq = s.meta?.liquidity ? `$${Math.round(s.meta.liquidity).toLocaleString()}` : "?";
  const top = s.meta?.topHolderPct ? `${s.meta.topHolderPct.toFixed(0)}%` : "?";

  return [
    `🔔 <b>SMART MONEY SIGNAL</b>  ·  Score ${s.score.toFixed(0)}/100`,
    ``,
    `<b>${sym}</b>${name ? `  —  ${name}` : ""}`,
    `<code>${s.token_address}</code>`,
    ``,
    `👥 <b>${s.buyer_count}</b> top wallets bought in the last hour`,
    `💰 Combined: ${vol}`,
    `📊 Price: ${price}  ·  Liq: ${liq}  ·  Top10 holders: ${top}`,
    ``,
    `<a href="https://birdeye.so/token/${s.token_address}?chain=solana">View on Birdeye</a>  ·  <a href="https://dexscreener.com/solana/${s.token_address}">Dexscreener</a>`
  ].join("\n");
}
