/**
 * Discord webhook fan-out. Users paste a webhook URL via the /discord
 * Telegram command; we mirror every signal into their server.
 */
import { publicClient } from "./db";

export function formatDiscordEmbed(s: {
  token_symbol: string | null;
  token_name: string | null;
  token_address: string;
  score: number;
  buyer_count: number;
  combined_volume_usd: number;
  meta: any;
  kind?: "buy" | "sell";
  id?: number;
}) {
  const sym = s.token_symbol || s.token_address.slice(0, 6);
  const isExit = s.kind === "sell";
  const color = isExit ? 0xef4444 : s.score >= 70 ? 0x22c55e : s.score >= 50 ? 0xf59e0b : 0x7c5cff;
  const title = isExit ? `🔴 EXIT SIGNAL · $${sym}` : `🚨 $${sym} · score ${Math.round(s.score)}/100`;
  const link = s.id
    ? `https://smart-money-sol.vercel.app/signal/${s.id}`
    : `https://smart-money-sol.vercel.app/token/${s.token_address}`;

  return {
    embeds: [
      {
        title,
        url: link,
        color,
        description: s.token_name || undefined,
        fields: [
          { name: "Buyers", value: `${s.buyer_count} top wallets`, inline: true },
          { name: "Volume", value: `$${Math.round(s.combined_volume_usd).toLocaleString()}`, inline: true },
          {
            name: "Liquidity",
            value: s.meta?.liquidity ? `$${Math.round(s.meta.liquidity).toLocaleString()}` : "?",
            inline: true
          }
        ],
        footer: { text: `${s.token_address}` },
        timestamp: new Date().toISOString()
      }
    ]
  };
}

export async function discordBroadcast(payload: any): Promise<number> {
  const sb = publicClient();
  if (!sb) return 0;
  const { data: hooks } = await sb.from("discord_hooks").select("webhook_url");
  if (!hooks?.length) return 0;
  let ok = 0;
  for (const h of hooks) {
    try {
      const r = await fetch(h.webhook_url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (r.ok) ok += 1;
    } catch {}
  }
  return ok;
}
