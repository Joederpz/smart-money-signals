/**
 * Cron: scan recent buys against subscriptions, fan out Telegram DMs.
 * Schedule every 3-5 min on cron-job.org.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function tgDM(chatId: string, text: string) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true })
  }).catch(() => {});
}

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();
  const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();

  // All active subs grouped by wallet
  const { data: subs } = await sb.from("subscriptions").select("chat_id, wallet, last_alerted_at");
  if (!subs?.length) return NextResponse.json({ ok: true, alerted: 0 });

  const watched = Array.from(new Set(subs.map((s: any) => s.wallet)));

  const { data: trades } = await sb
    .from("trades")
    .select("wallet, side, token_address, token_symbol, volume_usd, block_time")
    .in("wallet", watched)
    .eq("side", "buy")
    .gte("block_time", since)
    .order("block_time", { ascending: false });

  if (!trades?.length) return NextResponse.json({ ok: true, alerted: 0 });

  let alerted = 0;
  for (const sub of subs as any[]) {
    const lastAlerted = sub.last_alerted_at ? new Date(sub.last_alerted_at).getTime() : 0;
    const fresh = trades.filter(
      (t: any) => t.wallet === sub.wallet && new Date(t.block_time).getTime() > lastAlerted
    );
    for (const t of fresh.slice(0, 3)) {
      const sym = t.token_symbol || t.token_address.slice(0, 6);
      const vol = `$${Math.round(t.volume_usd || 0).toLocaleString()}`;
      await tgDM(
        sub.chat_id,
        [
          `🔔 <b>Tracked wallet bought</b>`,
          ``,
          `Wallet: <code>${sub.wallet.slice(0, 8)}…${sub.wallet.slice(-4)}</code>`,
          `Token: <b>$${sym}</b>`,
          `Size: ${vol}`,
          ``,
          `<a href="https://smart-money-sol.vercel.app/token/${t.token_address}">View</a>`
        ].join("\n")
      );
      alerted += 1;
    }
    if (fresh.length) {
      await sb
        .from("subscriptions")
        .update({ last_alerted_at: new Date().toISOString() })
        .eq("chat_id", sub.chat_id)
        .eq("wallet", sub.wallet);
    }
  }

  return NextResponse.json({ ok: true, alerted });
}
