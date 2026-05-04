import { publicClient } from "@/lib/db";

export const revalidate = 60;

export async function GET() {
  const sb = publicClient();
  const { data } = sb
    ? await sb
        .from("signals")
        .select("id, token_symbol, token_name, score, buyer_count, combined_volume_usd, detected_at, pnl_pct, kind")
        .order("detected_at", { ascending: false })
        .limit(40)
    : { data: null };

  const signals = data || [];
  const base = "https://smart-money-sol.vercel.app";
  const now = new Date().toUTCString();

  const items = signals
    .map((s: any) => {
      const sym = s.token_symbol || `Signal #${s.id}`;
      const kind = s.kind === "sell" ? "EXIT" : "BUY";
      const pnl = s.pnl_pct != null ? ` · ${s.pnl_pct > 0 ? "+" : ""}${s.pnl_pct.toFixed(1)}%` : "";
      const title = `${kind}: $${sym} — score ${Math.round(s.score)}${pnl}`;
      const desc = `${s.buyer_count} top-PnL Solana wallets ${s.kind === "sell" ? "sold" : "bought"} $${sym}. Combined volume: $${Math.round(s.combined_volume_usd || 0).toLocaleString()}.`;
      const link = `${base}/signal/${s.id}`;
      const date = new Date(s.detected_at).toUTCString();
      return `  <item>
    <title><![CDATA[${title}]]></title>
    <link>${link}</link>
    <guid isPermaLink="true">${link}</guid>
    <description><![CDATA[${desc}]]></description>
    <pubDate>${date}</pubDate>
  </item>`;
    })
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Smart Money Signals</title>
    <link>${base}</link>
    <description>Real-time alpha from Solana's top-PnL wallets. Powered by Birdeye.</description>
    <language>en-us</language>
    <lastBuildDate>${now}</lastBuildDate>
    <atom:link href="${base}/feed.xml" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>`;

  return new Response(xml, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "public, max-age=60, s-maxage=60"
    }
  });
}
