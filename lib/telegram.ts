/**
 * Telegram poster.
 *
 * Two flows:
 *  - tgSend(text, chatId) — direct send to a specific chat (for /track DMs)
 *  - tgBroadcast(text)    — fan out to every "*" subscriber from /start
 */

import { adminClient, publicClient } from "./db";

const API = "https://api.telegram.org";

async function rawSend(chatId: string | number, text: string, opts: { silent?: boolean } = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { ok: false, skipped: true as const };
  const res = await fetch(`${API}/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: false,
      disable_notification: !!opts.silent
    })
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, response: json };
}

/** Send to a specific chat (used by webhook responses + per-wallet alerts). */
export async function tgSend(text: string, chatId?: string | number, opts: { silent?: boolean } = {}) {
  const target = chatId ?? process.env.TELEGRAM_CHANNEL_ID;
  if (!target) return { ok: false, skipped: true as const };
  return rawSend(target, text, opts);
}

/** Fan out to every global subscriber (chat_ids with wallet="*"). Returns # delivered. */
export async function tgBroadcast(text: string): Promise<number> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return 0;

  let chatIds: string[] = [];
  try {
    const sb = publicClient();
    if (!sb) return 0;
    const { data } = await sb.from("subscriptions").select("chat_id").eq("wallet", "*");
    chatIds = Array.from(new Set((data || []).map((r: any) => String(r.chat_id))));
  } catch {
    return 0;
  }

  // Also send to legacy channel if configured (transitional)
  if (process.env.TELEGRAM_CHANNEL_ID) chatIds.push(String(process.env.TELEGRAM_CHANNEL_ID));

  let ok = 0;
  for (const id of chatIds) {
    const res = await rawSend(id, text);
    if (res.ok) ok += 1;
    // Telegram global rate limit ~30 msg/sec; we stagger lightly
    await new Promise((r) => setTimeout(r, 50));
  }
  return ok;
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
  kind?: "buy" | "sell";
  id?: number;
}): string {
  const sym = s.token_symbol || s.token_address.slice(0, 6);
  const name = s.token_name || "";
  const price = s.price_at_signal ? `$${s.price_at_signal.toPrecision(4)}` : "?";
  const vol = `$${Math.round(s.combined_volume_usd).toLocaleString()}`;
  const liq = s.meta?.liquidity ? `$${Math.round(s.meta.liquidity).toLocaleString()}` : "?";
  const top = s.meta?.topHolderPct ? `${s.meta.topHolderPct.toFixed(0)}%` : "?";
  const link = s.id
    ? `https://smart-money-sol.vercel.app/signal/${s.id}`
    : `https://smart-money-sol.vercel.app/token/${s.token_address}`;

  const isExit = s.kind === "sell";
  const header = isExit ? "🔴 <b>EXIT SIGNAL</b>" : "🔔 <b>SMART MONEY SIGNAL</b>";
  const action = isExit ? "sold" : "bought";

  return [
    `${header}  ·  Score ${s.score.toFixed(0)}/100`,
    ``,
    `<b>${sym}</b>${name ? `  —  ${name}` : ""}`,
    `<code>${s.token_address}</code>`,
    ``,
    `👥 <b>${s.buyer_count}</b> top wallets ${action} in the last hour`,
    `💰 Combined: ${vol}`,
    `📊 Price: ${price}  ·  Liq: ${liq}  ·  Top10 holders: ${top}`,
    ``,
    `<a href="${link}">Replay →</a>  ·  <a href="https://birdeye.so/token/${s.token_address}?chain=solana">Birdeye</a>`,
    ``,
    `<i>/mute to pause broadcasts</i>`
  ].join("\n");
}
