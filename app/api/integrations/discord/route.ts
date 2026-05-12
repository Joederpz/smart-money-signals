/**
 * POST /api/integrations/discord — register a Discord webhook for signal mirroring.
 * DELETE /api/integrations/discord — unregister.
 *
 * Self-service equivalent of the `/discord <url>` command in the Telegram bot.
 * We send a single test message to the webhook on register (proves the URL is
 * live AND lets the user see the signal format before subscribing).
 *
 * No auth — anyone with the webhook URL already controls that channel, so
 * registering it for mirroring is not a new permission grant.
 */
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";

const WEBHOOK_RE =
  /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+\/?$/;

function chatIdFor(url: string): string {
  return "web:" + crypto.createHash("sha256").update(url).digest("hex").slice(0, 16);
}

async function readUrl(req: NextRequest): Promise<string> {
  let url = new URL(req.url).searchParams.get("webhook_url") || "";
  if (!url) {
    try {
      const body = await req.json();
      url = String(body?.webhook_url || "");
    } catch {}
  }
  return url.trim();
}

export async function POST(req: NextRequest) {
  const url = await readUrl(req);
  if (!url) {
    return NextResponse.json({ ok: false, error: "missing_webhook_url" }, { status: 400 });
  }
  if (!WEBHOOK_RE.test(url)) {
    return NextResponse.json(
      { ok: false, error: "invalid_webhook_url", hint: "Must start with https://discord.com/api/webhooks/" },
      { status: 400 }
    );
  }

  // 1. Send a verification test message. If Discord rejects, we never persist.
  let testOk = false;
  let testError: string | undefined;
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embeds: [
          {
            title: "🚨 Smart Money Signals · webhook connected",
            description:
              "You'll receive every new signal in this channel as it fires.\n\n" +
              "Strategies: cluster, elite single, stealth holders, holder bleed, graduation.",
            color: 0x7c5cff,
            url: "https://smart-money-sol.vercel.app",
            fields: [
              { name: "Latency", value: "under 90s · on-chain → channel", inline: true },
              { name: "Filters", value: "score ≥ 30 by default", inline: true },
              { name: "Manage", value: "[/integrations/discord](https://smart-money-sol.vercel.app/integrations/discord)", inline: true }
            ],
            footer: { text: "smart-money-sol.vercel.app · powered by Birdeye" },
            timestamp: new Date().toISOString()
          }
        ]
      })
    });
    testOk = r.ok;
    if (!testOk) testError = `discord_returned_${r.status}`;
  } catch (e: any) {
    testError = `network_${String(e?.message || e).slice(0, 60)}`;
  }

  if (!testOk) {
    return NextResponse.json(
      { ok: false, error: "test_message_failed", detail: testError },
      { status: 502 }
    );
  }

  // 2. Persist (idempotent via unique chat_id).
  const sb = adminClient();
  const chatId = chatIdFor(url);
  const { error } = await sb
    .from("discord_hooks")
    .upsert({ chat_id: chatId, webhook_url: url }, { onConflict: "chat_id" });

  if (error) {
    return NextResponse.json({ ok: false, error: "persist_failed", detail: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    subscribed: true,
    chat_id_redacted: chatId.slice(0, 8) + "…",
    note: "Test message delivered. You'll receive every new signal."
  });
}

export async function DELETE(req: NextRequest) {
  const url = await readUrl(req);
  if (!url) return NextResponse.json({ ok: false, error: "missing_webhook_url" }, { status: 400 });
  if (!WEBHOOK_RE.test(url)) {
    return NextResponse.json({ ok: false, error: "invalid_webhook_url" }, { status: 400 });
  }

  const sb = adminClient();
  const chatId = chatIdFor(url);
  const { error } = await sb.from("discord_hooks").delete().eq("chat_id", chatId);
  if (error) {
    return NextResponse.json({ ok: false, error: "delete_failed", detail: error.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true, unsubscribed: true });
}
