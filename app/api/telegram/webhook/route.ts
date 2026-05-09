/**
 * Telegram bot webhook handler.
 *
 * Set up: register the webhook URL with Telegram once:
 *   curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://YOUR-DOMAIN/api/telegram/webhook?secret=<TG_WEBHOOK_SECRET>"
 *
 * Commands:
 *   /start                — show help + capture chat_id
 *   /alpha                — top current signal
 *   /risk <token>         — risk read on a token (symbol or address)
 *   /track <wallet>       — subscribe to alerts when this wallet buys
 *   /untrack <wallet>     — remove a subscription
 *   /list                 — show subscriptions
 *   /stats                — overall hit rate
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient, publicClient } from "@/lib/db";
import { tgSend, buildSignalPayload, buildSignalPayloadWithAi } from "@/lib/telegram";
import { assessRisk, tierLabel } from "@/lib/risk";
import { safeTokenOverview, tokenHolders } from "@/lib/birdeye";

export const dynamic = "force-dynamic";

const TG_API = "https://api.telegram.org";

/** Plain text reply */
async function reply(chatId: number | string, text: string) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  await fetch(`${TG_API}/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true
    })
  }).catch(() => {});
}

/** Reply with inline keyboard buttons */
async function replyWithButtons(chatId: number | string, text: string, keyboard: { text: string; url: string }[][]) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  await fetch(`${TG_API}/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: keyboard }
    })
  }).catch(() => {});
}

/** Send a full payload (text + reply_markup) */
async function rawReply(chatId: number | string, payload: { text: string; reply_markup?: any }) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  await fetch(`${TG_API}/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: payload.text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(payload.reply_markup ? { reply_markup: payload.reply_markup } : {})
    })
  }).catch(() => {});
}

export async function POST(req: NextRequest) {
  // Optional secret guard
  const secret = process.env.TG_WEBHOOK_SECRET;
  if (secret && req.nextUrl.searchParams.get("secret") !== secret) {
    return NextResponse.json({ ok: true }); // silently 200 to avoid retries
  }

  let update: any;
  try {
    update = await req.json();
  } catch {
    return NextResponse.json({ ok: true });
  }
  // Accept DM (message), channel posts, edits, etc.
  const msg = update.message || update.edited_message || update.channel_post || update.edited_channel_post;
  if (!msg || !msg.text) return NextResponse.json({ ok: true });

  const chatId = msg.chat.id;
  const text: string = msg.text.trim();
  const [cmdRaw, ...args] = text.split(/\s+/);
  const cmd = cmdRaw.replace(/@\w+$/, "").toLowerCase();

  try {
    if (cmd === "/start") {
      // Capture chat_id as a global subscriber so we can broadcast new signals
      try {
        const sb = adminClient();
        await sb
          .from("subscriptions")
          .upsert(
            { chat_id: String(chatId), wallet: "*" }, // "*" means "all signals"
            { onConflict: "chat_id,wallet" }
          );
      } catch {}
      await replyWithButtons(
        chatId,
        [
          "🧠 <b>Smart Money Signals</b>",
          "Real-time Solana alpha — alerts when smart money buys, sells, or holders quietly accumulate.",
          "",
          "✅ <b>You're subscribed</b> — every signal will DM you with one-click buy links.",
          "",
          "<b>5 signal types:</b>",
          "🚨 CLUSTER · 👑 ELITE · 🦅 STEALTH · 🩸 BLEED · 🎓 GRADUATION",
          "",
          "<b>Quick commands:</b>",
          "/alpha — top signal right now",
          "/top5 — top 5 last 24h",
          "/stats — 7-day track record",
          "/help — full guide (how to read signals, score tiers, when to buy)",
          "",
          "<b>More:</b> /price /risk /track /watch /discord /mute",
        ].join("\n"),
        [
          [
            { text: "📚 Full Guide", url: "https://smart-money-sol.vercel.app/guide" },
            { text: "🌐 Dashboard", url: "https://smart-money-sol.vercel.app" },
          ],
          [
            { text: "📊 Track Record", url: "https://smart-money-sol.vercel.app/track-record" },
            { text: "📡 Channel", url: "https://t.me/Smart_MoneySol" },
          ],
        ]
      );
    } else if (cmd === "/help" || cmd === "/guide") {
      await replyWithButtons(
        chatId,
        [
          "📚 <b>Smart Money Signals — Full Guide</b>",
          "",
          "<b>⚡ FIVE SIGNAL TYPES</b>",
          "",
          "🚨 <b>CLUSTER</b> — 2+ smart wallets buy same token. Highest conviction. Bread-and-butter buy signal.",
          "",
          "👑 <b>ELITE</b> — A top-15 PnL wallet buys solo. High-quality wallet, smaller cluster.",
          "",
          "🦅 <b>STEALTH</b> — Holders growing fast (+10–200%) while price stays flat. Catches accumulation BEFORE smart money confirms. Most predictive.",
          "",
          "🩸 <b>BLEED</b> — Holders dumping rapidly. Exit signal / avoid.",
          "",
          "🎓 <b>GRADUATION</b> — pump.fun token bonded to Raydium (~$69K mcap). Lifecycle event.",
          "",
          "<b>📊 SCORE TIERS</b> (the X/100 number)",
          "80–100 = 🟢 CONVICTION (strongest)",
          "60–79 = 🟢 STRONG (worth a position)",
          "35–59 = 🟡 MONITOR (wait for confirmation)",
          "&lt;35 = ⚪ WATCH (too thin)",
          "",
          "<b>⚠️ RISK TIERS</b>",
          "🟢 SAFE = $50k+ liquidity, no concentration",
          "🟡 CAUTION = small bag size only",
          "🔴 RISKY = low liq or one wallet &gt;90% (rug risk)",
          "",
          "<b>✅ RULE OF THUMB</b>",
          "YES if: Cluster (2+) + Score ≥60 + SAFE/CAUTION",
          "MAYBE if: Elite single + Score ≥60 + SAFE",
          "NO if: MONITOR/WATCH, RISKY, or single low-rank",
          "",
          "<b>🔗 CROSS-VALIDATION</b> (rarest, strongest)",
          "When stealth + cluster fire on the SAME token:",
          "🦅 → 🚨 = stealth predicted, smart money confirmed",
          "🚨 → 🦅 = smart money entered, holders followed",
          "Today's hits: $UFO +1864%, $ALPHA +489%, $Aliun 15min lead",
          "",
          "<b>Commands:</b>",
          "/alpha /top5 /stats /price &lt;tok&gt; /risk &lt;tok&gt;",
          "/track &lt;wallet&gt; /watch &lt;tok&gt; /discord &lt;url&gt;",
          "/mute /unmute",
        ].join("\n"),
        [
          [
            { text: "🌐 Dashboard", url: "https://smart-money-sol.vercel.app" },
            { text: "📈 Track Record", url: "https://smart-money-sol.vercel.app/track-record" },
          ],
          [
            { text: "🦅 Cross-validation", url: "https://smart-money-sol.vercel.app#cross-val" },
            { text: "🏆 Leaderboard", url: "https://smart-money-sol.vercel.app/leaderboard" },
          ],
        ]
      );
    } else if (cmd === "/mute") {
      const sb = adminClient();
      await sb.from("subscriptions").delete().eq("chat_id", String(chatId)).eq("wallet", "*");
      await reply(chatId, "🔇 Paused. You won't get global signal broadcasts. Wallet tracks still active. /unmute to resume.");
    } else if (cmd === "/unmute") {
      const sb = adminClient();
      await sb.from("subscriptions").upsert({ chat_id: String(chatId), wallet: "*" }, { onConflict: "chat_id,wallet" });
      await reply(chatId, "🔔 Subscribed to global signal broadcasts.");
    } else if (cmd === "/alpha" || cmd === "/top" || cmd === "/top5") {
      const sb = publicClient();
      const limit = cmd === "/top5" ? 5 : 1;
      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data } = sb
        ? await sb
            .from("signals")
            .select("*")
            .gte("detected_at", since24h)
            .order("score", { ascending: false })
            .limit(limit)
        : { data: null };
      const signals: any[] = data || [];
      if (!signals.length) {
        await reply(chatId, "No signals fired in the last 24h. Check back soon — new polls run every few minutes.");
      } else if (limit === 1) {
        // Send full signal card with buy buttons for the top signal
        const payload = await buildSignalPayloadWithAi(signals[0]);
        await rawReply(chatId, payload);
      } else {
        // Summary list with links, then offer to see best one in full
        const lines = [`🏆 <b>Top ${signals.length} signals — last 24h</b>`, ``];
        for (const [i, s] of signals.entries()) {
          const sym = s.token_symbol || s.token_address.slice(0, 6);
          const peak = s.peak_pct ?? s.pnl_pct;
          const peakStr = peak != null ? ` · 🏔 +${peak.toFixed(0)}%` : "";
          const tag = s.kind === "sell" ? " 🔴" : "";
          lines.push(
            `${i + 1}. <a href="https://smart-money-sol.vercel.app/signal/${s.id}">$${sym}</a>` +
            ` · score ${Math.round(s.score)} · ${s.buyer_count} buyers${peakStr}${tag}`
          );
        }
        lines.push(``);
        lines.push(`Use /alpha to get the top one with buy links`);
        await replyWithButtons(chatId, lines.join("\n"), [[
          { text: "📊 Dashboard", url: "https://smart-money-sol.vercel.app" },
          { text: "📈 Track Record", url: "https://smart-money-sol.vercel.app/track-record" },
        ]]);
      }
    } else if (cmd === "/risk") {
      const target = args[0];
      if (!target) {
        await reply(chatId, "Usage: /risk &lt;token symbol or address&gt;");
      } else {
        // Try as address; if symbol, look up via signals first
        let address = target;
        if (target.length < 32) {
          const sb = publicClient();
          const { data } = sb
            ? await sb.from("signals").select("token_address").ilike("token_symbol", target).limit(1)
            : { data: null };
          if (data?.[0]?.token_address) address = data[0].token_address;
          else {
            await reply(chatId, `No tracked-wallet activity for $${target}.`);
            return NextResponse.json({ ok: true });
          }
        }
        const meta = await safeTokenOverview(address).catch(() => null);
        let topPct: number | null = null;
        try {
          const h = await tokenHolders(address, 10);
          const top = h.items.slice(0, 10).reduce((s, x) => s + (x.uiAmount || 0), 0);
          const total = h.items.reduce((s, x) => s + (x.uiAmount || 0), 0);
          topPct = total > 0 ? (top / total) * 100 : null;
        } catch {}
        const risk = assessRisk({
          liquidity: meta?.liquidity,
          topHolderPct: topPct,
          v24hUSD: meta?.v24hUSD
        });
        await reply(
          chatId,
          [
            `<b>${meta?.symbol || target}</b> risk: ${tierLabel(risk.tier)}`,
            ``,
            `Liquidity: $${Math.round(meta?.liquidity || 0).toLocaleString()}`,
            `Top-10 holders: ${topPct?.toFixed(0) ?? "?"}%`,
            `24h vol: $${Math.round(meta?.v24hUSD || 0).toLocaleString()}`,
            ``,
            `${risk.reasons.join(" · ")}`
          ].join("\n")
        );
      }
    } else if (cmd === "/track") {
      const wallet = args[0];
      if (!wallet || wallet.length < 32) {
        await reply(chatId, "Usage: /track &lt;Solana wallet address&gt;");
      } else {
        const sb = adminClient();
        await sb.from("subscriptions").upsert({ chat_id: String(chatId), wallet }, { onConflict: "chat_id,wallet" });
        await reply(chatId, `✅ Tracking ${wallet.slice(0, 8)}…${wallet.slice(-4)}. You'll get an alert when this wallet buys.`);
      }
    } else if (cmd === "/untrack") {
      const wallet = args[0];
      if (!wallet) {
        await reply(chatId, "Usage: /untrack &lt;wallet&gt;");
      } else {
        const sb = adminClient();
        await sb.from("subscriptions").delete().eq("chat_id", String(chatId)).eq("wallet", wallet);
        await reply(chatId, `Untracked ${wallet.slice(0, 8)}…${wallet.slice(-4)}.`);
      }
    } else if (cmd === "/list") {
      const sb = publicClient();
      const { data } = sb ? await sb.from("subscriptions").select("wallet").eq("chat_id", String(chatId)) : { data: null };
      const wallets = (data || []).map((r: any) => r.wallet);
      if (!wallets.length) await reply(chatId, "No subscriptions yet. Use /track to add one.");
      else
        await reply(
          chatId,
          `<b>Tracking ${wallets.length} wallets:</b>\n` + wallets.map((w: string) => `• <code>${w}</code>`).join("\n")
        );
    } else if (cmd === "/stats") {
      const sb = publicClient();
      const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const { data } = sb
        ? await sb.from("signals").select("pnl_pct, peak_pct, score, token_symbol").gte("detected_at", since)
        : { data: null };
      const all = (data || []) as any[];
      const total = all.length;
      // Use peak_pct as primary — reflects best achievable return
      const withPeak = all.filter((s: any) => s.peak_pct != null || s.pnl_pct != null);
      const peakValues = withPeak.map((s: any) => s.peak_pct ?? s.pnl_pct ?? 0);
      const winners = peakValues.filter((v: number) => v > 0).length;
      const hitRate = peakValues.length ? Math.round((winners / peakValues.length) * 100) : 0;
      const avgPeak = peakValues.length
        ? peakValues.reduce((a: number, b: number) => a + b, 0) / peakValues.length
        : 0;
      const best = withPeak.reduce(
        (b: any, s: any) => ((s.peak_pct ?? s.pnl_pct ?? 0) > (b.peak_pct ?? b.pnl_pct ?? 0) ? s : b),
        withPeak[0] || null
      );
      await replyWithButtons(
        chatId,
        [
          `<b>📊 7-Day Performance Receipts</b>`,
          ``,
          `Signals fired: <b>${total}</b>`,
          `Peak hit rate: <b>${hitRate}%</b> (${winners}/${peakValues.length} went positive)`,
          `Avg peak return: <b>${avgPeak > 0 ? "+" : ""}${avgPeak.toFixed(1)}%</b>`,
          best ? `Best call (peak): <b>+${(best.peak_pct ?? best.pnl_pct ?? 0).toFixed(0)}%</b> $${best.token_symbol || "?"}` : "",
          ``,
          `📈 Peak = highest price reached after signal (best achievable exit)`,
        ].filter(Boolean).join("\n"),
        [[
          { text: "📊 Full Track Record", url: "https://smart-money-sol.vercel.app/track-record" },
          { text: "📡 Join Channel", url: "https://t.me/Smart_MoneySol" },
        ]]
      );
    } else if (cmd === "/price") {
      const target = args[0];
      if (!target) {
        await reply(chatId, "Usage: /price &lt;token symbol or address&gt;");
      } else {
        let address = target;
        if (target.length < 32) {
          const sb = publicClient();
          const { data } = sb
            ? await sb.from("signals").select("token_address").ilike("token_symbol", target).order("detected_at", { ascending: false }).limit(1)
            : { data: null };
          if (data?.[0]?.token_address) address = data[0].token_address;
          else { await reply(chatId, `No tracked activity for $${target}.`); return NextResponse.json({ ok: true }); }
        }
        const meta = await safeTokenOverview(address).catch(() => null);
        if (!meta?.price) { await reply(chatId, `No price data available for ${target}.`); return NextResponse.json({ ok: true }); }
        const change = meta.priceChange24hPercent;
        await reply(
          chatId,
          [
            `<b>$${meta.symbol || target}</b> — ${meta.name || ""}`,
            ``,
            `💵 Price: <b>$${meta.price < 0.001 ? meta.price.toExponential(3) : meta.price.toPrecision(5)}</b>`,
            change != null ? `📈 24h: ${change >= 0 ? "+" : ""}${change.toFixed(2)}%` : "",
            meta.liquidity ? `💧 Liq: $${Math.round(meta.liquidity).toLocaleString()}` : "",
            meta.marketCap ? `🏦 MCap: $${Math.round(meta.marketCap).toLocaleString()}` : "",
            meta.v24hUSD ? `📊 Vol 24h: $${Math.round(meta.v24hUSD).toLocaleString()}` : "",
            ``,
            `<a href="https://birdeye.so/token/${address}?chain=solana">Birdeye →</a>`
          ].filter(Boolean).join("\n")
        );
      }
    } else if (cmd === "/discord") {
      const url = args[0];
      const sb = adminClient();
      if (!url) {
        await reply(chatId, "Usage: /discord &lt;webhook URL&gt;\n\nGet one from: Server Settings → Integrations → Webhooks → New.\nUse /discord off to remove.");
      } else if (url.toLowerCase() === "off") {
        await sb.from("discord_hooks").delete().eq("chat_id", String(chatId));
        await reply(chatId, "🔌 Discord webhook removed.");
      } else if (!url.startsWith("https://discord.com/api/webhooks/") && !url.startsWith("https://discordapp.com/api/webhooks/")) {
        await reply(chatId, "That doesn't look like a Discord webhook URL. Should start with https://discord.com/api/webhooks/...");
      } else {
        await sb.from("discord_hooks").upsert({ chat_id: String(chatId), webhook_url: url }, { onConflict: "chat_id" });
        await reply(chatId, "🪝 Discord hooked up. Every new signal will mirror to your server.");
      }
    } else if (cmd === "/watch") {
      const sb = adminClient();
      const target = args[0];
      if (!target) {
        await reply(chatId, "Usage: /watch &lt;token address&gt;\nUse /watchlist to see your pinned tokens.");
      } else if (target.length < 32) {
        await reply(chatId, "Need a full Solana token address.");
      } else {
        await sb.from("watchlist").upsert({ chat_id: String(chatId), token_address: target }, { onConflict: "chat_id,token_address" });
        await reply(chatId, `📌 Watching ${target.slice(0, 8)}…${target.slice(-4)}. You'll be notified on new signals for it.`);
      }
    } else if (cmd === "/unwatch") {
      const sb = adminClient();
      const target = args[0];
      if (!target) {
        await reply(chatId, "Usage: /unwatch &lt;token address&gt;");
      } else {
        await sb.from("watchlist").delete().eq("chat_id", String(chatId)).eq("token_address", target);
        await reply(chatId, `Removed ${target.slice(0, 8)}…${target.slice(-4)}.`);
      }
    } else if (cmd === "/watchlist") {
      const sb = publicClient();
      const { data } = sb ? await sb.from("watchlist").select("token_address").eq("chat_id", String(chatId)) : { data: null };
      const tokens = (data || []).map((r: any) => r.token_address);
      if (!tokens.length) await reply(chatId, "Watchlist is empty. Use /watch &lt;address&gt; to pin a token.");
      else await reply(chatId, `<b>Watching ${tokens.length} tokens:</b>\n` + tokens.map((t: string) => `• <code>${t}</code>`).join("\n"));
    } else if (cmd === "/alerts") {
      const sb = publicClient();
      const { data } = sb
        ? await sb.from("alert_rules").select("id, name, min_score, max_risk, kind, min_buyers").eq("chat_id", String(chatId))
        : { data: null };
      const rules = data || [];
      if (!rules.length) {
        await reply(
          chatId,
          [
            "<b>No saved alert rules.</b>",
            "",
            "Create one with /addalert e.g.:",
            "<code>/addalert score=70 risk=safe kind=buy buyers=3</code>",
            "",
            "Then /alerts shows them, /delalert &lt;id&gt; removes."
          ].join("\n")
        );
      } else {
        await reply(
          chatId,
          `<b>Your alerts:</b>\n` +
            rules
              .map(
                (r: any) =>
                  `#${r.id} ${r.name || ""} — score≥${r.min_score}, risk≤${r.max_risk}, kind=${r.kind}, buyers≥${r.min_buyers}`
              )
              .join("\n")
        );
      }
    } else if (cmd === "/addalert") {
      const sb = adminClient();
      const opts: any = { chat_id: String(chatId), min_score: 0, max_risk: "risky", kind: "any", min_buyers: 2 };
      for (const a of args) {
        const [k, v] = a.split("=");
        if (k === "score") opts.min_score = parseFloat(v) || 0;
        if (k === "risk") opts.max_risk = ["safe", "caution", "risky"].includes(v) ? v : "risky";
        if (k === "kind") opts.kind = ["buy", "sell", "any"].includes(v) ? v : "any";
        if (k === "buyers") opts.min_buyers = parseInt(v) || 2;
        if (k === "name") opts.name = v;
      }
      const { data, error } = await sb.from("alert_rules").insert(opts).select("id").single();
      if (error) await reply(chatId, `Failed: ${error.message}`);
      else
        await reply(
          chatId,
          `✅ Alert #${data?.id} saved. Triggers when score≥${opts.min_score} · risk≤${opts.max_risk} · kind=${opts.kind} · buyers≥${opts.min_buyers}`
        );
    } else if (cmd === "/delalert") {
      const sb = adminClient();
      const id = parseInt(args[0]);
      if (!id) await reply(chatId, "Usage: /delalert &lt;id&gt;");
      else {
        await sb.from("alert_rules").delete().eq("chat_id", String(chatId)).eq("id", id);
        await reply(chatId, `Deleted alert #${id}.`);
      }
    } else if (cmd.startsWith("/")) {
      await reply(chatId, "Unknown command. Try /help.");
    }
  } catch (e: any) {
    console.error("TG webhook error:", e);
    await reply(chatId, "Something broke on my end. Try again in a sec.");
  }

  return NextResponse.json({ ok: true });
}
