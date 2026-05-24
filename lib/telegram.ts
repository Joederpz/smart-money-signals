/**
 * Telegram poster.
 *
 * Two flows:
 *  - tgSend(text, chatId) — direct send to a specific chat (for /track DMs)
 *  - tgBroadcast(payload) — fan out to every "*" subscriber from /start
 *
 * Signal messages include inline keyboard buttons for quick buys.
 */

import { adminClient, publicClient } from "./db";
import { assessRisk } from "./risk";
import { generateCommentary } from "./commentary";

const API = "https://api.telegram.org";

type TgPayload = { text: string; reply_markup?: any };

async function rawSend(
  chatId: string | number,
  payload: string | TgPayload,
  opts: { silent?: boolean } = {}
) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { ok: false, skipped: true as const };

  const text = typeof payload === "string" ? payload : payload.text;
  const reply_markup = typeof payload === "string" ? undefined : payload.reply_markup;

  const res = await fetch(`${API}/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      disable_notification: !!opts.silent,
      ...(reply_markup ? { reply_markup } : {})
    })
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, response: json };
}

/** Send to a specific chat (used by webhook responses + per-wallet alerts). */
export async function tgSend(
  payload: string | TgPayload,
  chatId?: string | number,
  opts: { silent?: boolean } = {}
) {
  const target = chatId ?? process.env.TELEGRAM_CHANNEL_ID;
  if (!target) return { ok: false, skipped: true as const };
  return rawSend(target, payload, opts);
}

/**
 * Fan out to every global subscriber (chat_ids with wallet="*"). Returns # delivered.
 *
 * `opts.score`: when set AND `TELEGRAM_CHANNEL_MIN_SCORE` env is set AND score
 *   is below that floor, the public channel is excluded from this fan-out.
 *   DM subscribers always get everything regardless — they opted in. Use this
 *   to keep the public channel curated (e.g. only score >= 60) while still
 *   delivering every signal to opt-in subscribers.
 *
 *   Special-event broadcasts (digest, exit alert, stealth celebration) should
 *   omit `score` so they always reach the channel.
 */
export async function tgBroadcast(
  payload: string | TgPayload,
  opts: { score?: number } = {}
): Promise<number> {
  // KILL SWITCH: when BROADCASTS_PAUSED=true, public fan-out is suppressed.
  // Admin alerts via tgSend(adminChatId) are unaffected (they bypass this fn).
  // Reverse by removing the env var or setting it to anything other than "true".
  if (process.env.BROADCASTS_PAUSED === "true") {
    console.log("[tgBroadcast] skipped — BROADCASTS_PAUSED=true (admin-only mode)");
    return 0;
  }
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return 0;

  let chatIds: string[] = [];
  try {
    // Use adminClient so RLS doesn't block reads from subscriptions table.
    // publicClient can't read it (correctly — chat_ids are private),
    // but server-side code needs to fan out to all subs.
    const sb = adminClient();
    if (!sb) return 0;
    const { data } = await sb.from("subscriptions").select("chat_id").eq("wallet", "*");
    chatIds = Array.from(new Set((data || []).map((r: any) => String(r.chat_id))));
  } catch (e) {
    console.error("[tgBroadcast] subscription query failed:", e);
    return 0;
  }

  // Channel fan-out, gated by optional TELEGRAM_CHANNEL_MIN_SCORE floor.
  const channelId = process.env.TELEGRAM_CHANNEL_ID;
  if (channelId) {
    const channelMinScore = parseFloat(process.env.TELEGRAM_CHANNEL_MIN_SCORE || "0");
    const skipChannel = opts.score != null && opts.score < channelMinScore;
    if (skipChannel) {
      console.log(`[tgBroadcast] channel ${channelId} skipped — score ${opts.score} < TELEGRAM_CHANNEL_MIN_SCORE ${channelMinScore}`);
    } else {
      chatIds.push(String(channelId));
    }
  }

  // Channel-only CTA footer: pulls public-channel viewers into the bot's DM
  // flow where they get every signal, not just the curated conviction-tier
  // ones. DM subscribers already opted in — no need to nudge them again.
  const channelFooter =
    `\n\n━━━━━━━━━━━━━━━━\n💎 <b>Want every signal?</b> The public channel only shows conviction-tier (score ≥ ${process.env.TELEGRAM_CHANNEL_MIN_SCORE || "60"}). DM <a href="https://t.me/PhantomEdgeSmartMoneyBot">@PhantomEdgeSmartMoneyBot</a> and hit /start to receive every cluster · elite · stealth · graduation · bleed signal as it fires.`;
  const publicChannelId = process.env.TELEGRAM_CHANNEL_ID ? String(process.env.TELEGRAM_CHANNEL_ID) : null;

  let ok = 0;
  for (const id of chatIds) {
    // Append CTA only when sending to the public channel
    let p = payload;
    if (publicChannelId && id === publicChannelId) {
      if (typeof p === "string") {
        p = p + channelFooter;
      } else if (p && typeof p === "object" && typeof p.text === "string") {
        p = { ...p, text: p.text + channelFooter };
      }
    }
    const res = await rawSend(id, p);
    if (res.ok) ok += 1;
    // Telegram global rate limit ~30 msg/sec; stagger lightly
    await new Promise((r) => setTimeout(r, 60));
  }
  return ok;
}

// ─── Risk helpers ─────────────────────────────────────────────────────────────

function getRiskDisplay(meta: any): { label: string; emoji: string } {
  const risk = assessRisk({
    liquidity: meta?.liquidity,
    topHolderPct: meta?.topHolderPct,
    v24hUSD: meta?.v24hUSD,
    marketCap: meta?.marketCap,
  });
  const emojis: Record<string, string> = { safe: "✅", caution: "⚠️", risky: "🔶", rug: "🚨" };
  const labels: Record<string, string> = { safe: "LOW RISK", caution: "CAUTION", risky: "RISKY", rug: "HIGH RISK" };
  return { label: labels[risk.tier] ?? "UNKNOWN", emoji: emojis[risk.tier] ?? "❓" };
}

function fmtPrice(p: number | null): string {
  if (!p) return "?";
  if (p < 0.000001) return `$${p.toExponential(2)}`;
  if (p < 0.001) return `$${p.toFixed(7)}`;
  if (p < 1) return `$${p.toPrecision(4)}`;
  return `$${p.toFixed(2)}`;
}

function fmtUsd(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}K`;
  return `$${Math.round(n)}`;
}

function scoreBar(score: number): string {
  const filled = Math.round((score / 100) * 8);
  return "█".repeat(filled) + "░".repeat(8 - filled);
}

function scoreTierLabel(score: number): string {
  if (score >= 80) return "CONVICTION";
  if (score >= 60) return "STRONG";
  if (score >= 40) return "MONITOR";
  return "WATCH";
}

/**
 * Structured prediction — BULLISH/MOMENTUM/MONITOR/etc with time horizon.
 * Matches the ML-classification framing competitors use, but driven by
 * deterministic rules over score + buyer_count + risk + kind. Fast, free,
 * no model latency.
 */
function getPrediction(s: SignalForMessage): { label: string; horizon: string; emoji: string } {
  if (s.kind === "sell") {
    return { label: "BEARISH", horizon: "exit · smart money distributing", emoji: "📉" };
  }
  // Heuristic: high-score cluster = momentum, elite-single = accumulation
  if (s.score >= 70 && s.buyer_count >= 2) {
    return { label: "BULLISH", horizon: "momentum · 1-4h play", emoji: "🚀" };
  }
  if (s.score >= 70 && s.buyer_count === 1) {
    return { label: "ACCUMULATION", horizon: "elite single · 4-24h watch", emoji: "🎯" };
  }
  if (s.score >= 50) {
    return { label: "STRONG", horizon: "build conviction · 1-2h window", emoji: "📊" };
  }
  if (s.score >= 30) {
    return { label: "MONITOR", horizon: "wait for confirmation", emoji: "👀" };
  }
  return { label: "WATCH", horizon: "low conviction", emoji: "⏳" };
}

// ─── Main signal message builder ───────────────────────────────────────────────

export type SignalForMessage = {
  token_symbol: string | null;
  token_name: string | null;
  token_address: string;
  score: number;
  buyer_count: number;
  buyer_ranks?: number[] | null;
  combined_volume_usd: number;
  price_at_signal: number | null;
  peak_pct?: number | null;
  meta: any;
  kind?: "buy" | "sell" | "stealth" | "graduation" | "bleed";
  id?: number;
};

/**
 * Build the Telegram payload synchronously WITHOUT AI commentary.
 * Kept for callers that need an instant payload (or for testing).
 */
export function buildSignalPayload(s: SignalForMessage): TgPayload {
  return buildSignalPayloadInternal(s, null);
}

/**
 * Build the Telegram payload WITH AI commentary inserted.
 * Calls Groq (~500ms) to generate a 1-2 sentence trader-focused read on the signal.
 * Falls back gracefully to no-commentary version if AI fails.
 */
export async function buildSignalPayloadWithAi(s: SignalForMessage): Promise<TgPayload> {
  let aiText: string | null = null;
  try {
    aiText = await generateCommentary({
      symbol: s.token_symbol || s.token_address.slice(0, 6),
      buyer_count: s.buyer_count,
      combined_volume_usd: s.combined_volume_usd,
      score: s.score,
      liquidity: s.meta?.liquidity,
      marketCap: s.meta?.marketCap,
      topHolderPct: s.meta?.topHolderPct,
      v24hUSD: s.meta?.v24hUSD,
      buyer_ranks: (s.buyer_ranks && s.buyer_ranks.length ? s.buyer_ranks : s.meta?.buyerRanks) || [],
      // Holder data — Phase 1 + stealth metadata — improves Grok's commentary
      // by giving it a concrete adoption-curve signal beyond price/volume.
      kind: s.kind,
      holderCount: s.meta?.holderCount,
      holderDelta24h: s.meta?.holderDelta24h,
      holderDeltaPct24h: s.meta?.holderDeltaPct24h,
      stealthGrowthPct: s.meta?.stealthGrowthPct,
      stealthOldHolders: s.meta?.stealthOldHolders,
      stealthCurrentHolders: s.meta?.stealthCurrentHolders,
    });
  } catch (e) {
    console.error("[telegram] AI commentary failed, sending without:", e);
  }
  return buildSignalPayloadInternal(s, aiText);
}

/** Internal: builds the payload, optionally injecting AI commentary. */
function buildSignalPayloadInternal(s: SignalForMessage, aiText: string | null): TgPayload {
  const sym = s.token_symbol || s.token_address.slice(0, 6);
  const name = s.token_name ? ` — ${s.token_name}` : "";
  const addr = s.token_address;
  const isExit = s.kind === "sell";
  const risk = getRiskDisplay(s.meta);

  // Score bar
  const bar = scoreBar(s.score);

  // Buyer ranks — show top 5. The column is `buyer_ranks` but signal rows
  // also stash the same array in meta.buyerRanks; check both.
  const rawRanks = (s.buyer_ranks && s.buyer_ranks.length ? s.buyer_ranks : s.meta?.buyerRanks) || [];
  const ranks = rawRanks
    .slice()
    .sort((a: number, b: number) => a - b) // best ranks first
    .slice(0, 5)
    .map((r: number) => `#${r}`)
    .join(" · ");

  // Market cap & volume from meta
  const mcap = s.meta?.marketCap ? fmtUsd(s.meta.marketCap) : null;
  const vol24 = s.meta?.v24hUSD ? fmtUsd(s.meta.v24hUSD) : null;
  const liq = s.meta?.liquidity ? fmtUsd(s.meta.liquidity) : null;
  const top10 = s.meta?.topHolderPct ? `${Math.round(s.meta.topHolderPct)}%` : null;

  // Holders + 24h delta — built on Birdeye holder data
  const fmtN = (n: number) =>
    n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `${n}`;
  const holders = typeof s.meta?.holderCount === "number" ? fmtN(s.meta.holderCount) : null;
  const hd = s.meta?.holderDelta24h;
  const hdPct = s.meta?.holderDeltaPct24h;
  const holdersLine = holders
    ? typeof hd === "number" && typeof hdPct === "number" && hd !== 0
      ? `👥 Holders: <b>${holders}</b> (${hd > 0 ? "+" : ""}${fmtN(Math.abs(hd))} / 24h · ${hdPct >= 0 ? "+" : ""}${hdPct.toFixed(1)}%)`
      : `👥 Holders: <b>${holders}</b>`
    : "";

  // Peak context
  const peakLine =
    s.peak_pct != null && s.peak_pct > 0 && !isExit
      ? `\n🏔 Previous peak on this token: <b>+${s.peak_pct.toFixed(0)}%</b>`
      : "";

  const signalUrl = s.id
    ? `https://smart-money-sol.vercel.app/signal/${s.id}`
    : `https://smart-money-sol.vercel.app`;

  const tierLabel = scoreTierLabel(s.score);
  const pred = getPrediction(s);
  const isStealth = (s as any).kind === "stealth";
  const isGraduation = (s as any).kind === "graduation";
  const isBleed = (s as any).kind === "bleed";
  const header = isExit
    ? `🔴 <b>EXIT SIGNAL · ${tierLabel} · ${Math.round(s.score)}/100</b>`
    : isGraduation
      ? `🎓 <b>GRADUATED · pump.fun → Raydium</b>`
      : isBleed
        ? `🩸 <b>HOLDER BLEED · DISTRIBUTION WARNING · ${Math.round(s.score)}/100</b>`
        : isStealth
          ? `🦅 <b>STEALTH ACCUMULATION · ${tierLabel} · ${Math.round(s.score)}/100</b>`
          : `🚨 <b>${tierLabel} · ${Math.round(s.score)}/100</b>`;

  // Per-kind second-line copy:
  //  cluster — buyer count + volume
  //  stealth — holder growth (positive direction)
  //  graduation — bonding curve closed + new Raydium liq
  //  bleed — holder drop + distribution warning
  const stealthGrowth = (s.meta as any)?.stealthGrowthPct;
  const stealthOld = (s.meta as any)?.stealthOldHolders;
  const stealthNew = (s.meta as any)?.stealthCurrentHolders;
  const action = isExit ? "SOLD" : "BOUGHT";
  const volumeLine = isGraduation
    ? `🎓 Bonding curve closed · <b>${liq || "—"}</b> Raydium liquidity unlocked`
    : isBleed
      ? `🩸 Holders <b>${stealthOld ?? "?"} → ${stealthNew ?? "?"}</b>${typeof stealthGrowth === "number" ? ` (${stealthGrowth.toFixed(1)}%)` : ""} · distribution underway`
      : isStealth
        ? `🦅 Holders <b>${stealthOld ?? "?"} → ${stealthNew ?? "?"}</b>${typeof stealthGrowth === "number" ? ` (+${stealthGrowth.toFixed(1)}%)` : ""} · no cluster yet`
        : `💰 ${s.buyer_count} wallet${s.buyer_count > 1 ? "s" : ""} ${action} · ${fmtUsd(s.combined_volume_usd)} combined`;

  const lines = [
    header,
    `<code>${bar}</code>`,
    ``,
    `<b>$${sym}</b>${name}`,
    // Address: HTML <code> already gives Telegram mobile tap-to-copy. Adding
    // 📋 prefix as a visible affordance — without it, most users don't realize
    // the monospace block is interactive.
    `📋 <code>${addr}</code>`,
    ``,
    `${risk.emoji} <b>${risk.label}</b>${liq ? ` · Liq ${liq}` : ""}${top10 ? ` · Top10: ${top10}` : ""}`,
    volumeLine,
    ranks ? `👑 Elite buyers: ${ranks}` : "",
    ``,
    [
      `💵 Price: <b>${fmtPrice(s.price_at_signal)}</b>`,
      mcap ? `MCap: ${mcap}` : "",
      vol24 ? `Vol 24h: ${vol24}` : "",
    ].filter(Boolean).join("  ·  "),
    holdersLine,
    peakLine,
    `\n${pred.emoji} <b>${pred.label}</b> · ${pred.horizon}`,
    // Always say "AI read" — the actual provider rotates (Grok → Claude →
    // Groq → rule-based) and exposing which one fell-back-to is noise.
    aiText ? `🤖 <b>AI read:</b> <i>${aiText}</i>\n` : ``,
    `🌐 <a href="${signalUrl}">Full analysis →</a>  ·  @Smart_MoneySol`,
  ].filter((l) => l !== "").join("\n");

  // Inline keyboard — buy links + research links.
  // Pump.fun tokens: addresses end in "pump" (their vanity-mint pattern).
  const isPump = addr.endsWith("pump") || s.meta?.source === "pump";

  const axiomLink = `https://axiom.trade/meme/${addr}`;
  const jupLink = `https://jup.ag/swap?sell=So11111111111111111111111111111111111111112&buy=${addr}`;
  const rayLink = `https://raydium.io/swap/?inputMint=sol&outputMint=${addr}`;
  const pumpLink = `https://pump.fun/coin/${addr}`;
  const dexLink = `https://dexscreener.com/solana/${addr}`;
  const birdLink = `https://birdeye.so/token/${addr}?chain=solana`;
  const trackLink = signalUrl;

  const keyboard: any[][] = [];

  if (!isExit) {
    if (isPump) {
      // Pump tokens: Pump.fun + Axiom handle the bonding curve, Jupiter + Raydium
      // pick up after graduation. All four slots populated for max coverage.
      keyboard.push([
        { text: "🚀 Pump.fun", url: pumpLink },
        { text: "⚡ Axiom", url: axiomLink },
      ]);
      keyboard.push([
        { text: "⚡ Jupiter", url: jupLink },
        { text: "🌊 Raydium", url: rayLink },
      ]);
    } else {
      // Migrated/non-pump tokens: Axiom + Jupiter for routing, Raydium direct.
      keyboard.push([
        { text: "⚡ Axiom", url: axiomLink },
        { text: "⚡ Jupiter", url: jupLink },
      ]);
      keyboard.push([
        { text: "🌊 Raydium", url: rayLink },
      ]);
    }
  }

  // Research row
  keyboard.push([
    { text: "📊 Dexscreener", url: dexLink },
    { text: "🦅 Birdeye", url: birdLink },
  ]);

  // Track row
  keyboard.push([
    { text: "🔍 Full Signal & Analysis", url: trackLink },
    { text: "📈 Track Record", url: "https://smart-money-sol.vercel.app/track-record" },
  ]);

  return {
    text: lines,
    reply_markup: { inline_keyboard: keyboard },
  };
}

/** Legacy plain-text format (still used by some webhook replies) */
export function formatSignalMessage(s: SignalForMessage): string {
  return buildSignalPayload(s).text;
}

/**
 * One-time celebration broadcast for the very first stealth-accumulation
 * signal we ever fire. Pure announcement (no buy buttons) — the regular
 * stealth alert with buy buttons fires immediately after.
 *
 * detect-signals gates this on app_state.first_stealth_telegram_at so it
 * only ever broadcasts once.
 */
/**
 * Stealth-exit composite alert: fired when a bleed signal hits a token that
 * already had a stealth signal fire. Symmetric to the cross-validation entry
 * pattern — instead of "stealth predicted, cluster confirmed (BUY)", it's
 * "stealth caught the entry, bleed is signaling the exit (SELL/take profit)."
 */
export function buildStealthExitAlert(s: SignalForMessage): TgPayload {
  const sym = s.token_symbol || s.token_address.slice(0, 6);
  const dropPct = (s.meta as any)?.stealthGrowthPct; // bleed stores drop magnitude in stealthGrowthPct
  const oldH = (s.meta as any)?.stealthOldHolders;
  const newH = (s.meta as any)?.stealthCurrentHolders;
  const signalUrl = s.id
    ? `https://smart-money-sol.vercel.app/signal/${s.id}`
    : `https://smart-money-sol.vercel.app`;

  const dropLine =
    typeof oldH === "number" && typeof newH === "number"
      ? `Holders just dropped <b>${oldH} → ${newH}</b>${typeof dropPct === "number" ? ` (<b>${dropPct.toFixed(1)}%</b>)` : ""} — community is fleeing.`
      : `Holders are bleeding out fast.`;

  const text = [
    `🚨🦅 <b>STEALTH EXIT — $${sym}</b>`,
    ``,
    `Earlier we caught $${sym} on stealth accumulation (holders rising, price flat). Now bleed is firing — the symmetric exit signal.`,
    ``,
    dropLine,
    ``,
    `<b>If you took the entry, this is your cue to consider exiting.</b>`,
    ``,
    `🔗 <a href="${signalUrl}">View bleed signal</a>  ·  <a href="https://smart-money-sol.vercel.app/?kind=stealth">All stealth</a>`,
  ].join("\n");

  return { text };
}

export function buildFirstStealthCelebration(s: SignalForMessage): TgPayload {
  const sym = s.token_symbol || s.token_address.slice(0, 6);
  const oldH = (s.meta as any)?.stealthOldHolders;
  const newH = (s.meta as any)?.stealthCurrentHolders;
  const growth = (s.meta as any)?.stealthGrowthPct;
  const signalUrl = s.id
    ? `https://smart-money-sol.vercel.app/signal/${s.id}`
    : `https://smart-money-sol.vercel.app`;

  const growthLine =
    typeof oldH === "number" && typeof newH === "number"
      ? `$${sym} holders <b>${oldH} → ${newH}</b>${typeof growth === "number" ? ` (<b>+${growth.toFixed(1)}%</b>)` : ""} — flat price, no cluster yet.`
      : `$${sym} caught in a stealth-accumulation pattern.`;

  const text = [
    `🦅 <b>FIRST EVER STEALTH ACCUMULATION SIGNAL</b>`,
    ``,
    `We just caught a stealth pattern live — the first ever fired by Smart Money Signals.`,
    ``,
    growthLine,
    ``,
    `Built on @birdeye_data's Token Holder Chart API (shipped May 7). We shipped a product on top of it May 8 — <b>24-hour turnaround</b>.`,
    ``,
    `<i>"Price charts don't show accumulation. Holder retention does."</i>`,
    ``,
    `Three signal types now live: 🚨 Cluster · 👑 Elite · 🦅 Stealth`,
    ``,
    `🔗 <a href="${signalUrl}">Full signal</a>  ·  <a href="https://smart-money-sol.vercel.app">Dashboard</a>`,
    ``,
    `Built for @birdeye_data Build-In-Public Sprint 3.`,
  ].join("\n");

  return { text }; // pure announcement, no reply_markup
}
