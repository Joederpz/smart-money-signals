/**
 * Cron: detect signals from recent trades and post to Telegram + X.
 * Schedule every 2-5 min after poll-wallets.
 */
import { NextRequest, NextResponse } from "next/server";
import { detectSignals, detectTrendingSignals, detectEliteSignals, detectStealthAccumulation, detectGraduations, detectHolderBleed, persistSignals, scoreSignal } from "@/lib/signals";
import { adminClient } from "@/lib/db";
import { tgBroadcast, tgSend, buildSignalPayloadWithAi, buildFirstStealthCelebration, buildStealthExitAlert } from "@/lib/telegram";
import { xPost, xPostThread, formatXSignal, formatXFirstStealthThread } from "@/lib/xpost";
import { discordBroadcast, formatDiscordEmbed } from "@/lib/discord";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  // Heartbeat written IMMEDIATELY after auth so the dashboard can prove the
  // cron fired even when upstream API issues (Birdeye 429, DexScreener slow)
  // cause the run to exceed maxDuration. We overwrite at the bottom with the
  // real candidate/persisted counts — but if we never get there, at least
  // the timestamp shows "cron is firing".
  try {
    await adminClient().from("app_state").upsert({
      key: "last_detect_signals",
      value: { at: new Date().toISOString(), status: "started" }
    });
  } catch {}

  // Cross-validation bypass: query tokens with active stealth signals (last 7d)
  // so the cluster detector can waive its volume floor on confirming buys.
  // Story: "stealth caught it, smart wallets confirmed" — true regardless of
  // dollar size. Without this, $300/$100 cluster gates suppress small alpha
  // confirmations that ARE the cross-validation moment.
  const sbEarly = adminClient();
  const stealthSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: stealthTokens } = await sbEarly
    .from("signals")
    .select("token_address")
    .eq("kind", "stealth")
    .gte("detected_at", stealthSince);
  const stealthAddrs = new Set<string>(
    (stealthTokens || []).map((r: any) => r.token_address).filter(Boolean)
  );
  console.log(`[detect-signals] cross-val bypass set: ${stealthAddrs.size} active stealth tokens`);

  // CREDIT-EXHAUSTION HEARTBEAT: if poll-wallets has been stale for >2h
  // (Birdeye CU likely exhausted), fire a one-time admin alert so we know
  // immediately instead of finding out from a stale dashboard hours later.
  // Throttled to once per 6h via app_state.last_cu_alert_at.
  try {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: lastTradeRow } = await sbEarly
      .from("trades")
      .select("block_time")
      .gte("block_time", since24h)
      .order("block_time", { ascending: false })
      .limit(1);
    const lastTradeAt = lastTradeRow?.[0]?.block_time;
    const lastTradeMinAgo = lastTradeAt
      ? Math.floor((Date.now() - new Date(lastTradeAt).getTime()) / 60000)
      : 9999;

    if (lastTradeMinAgo > 120) {
      const { data: alertFlag } = await sbEarly
        .from("app_state")
        .select("value")
        .eq("key", "last_cu_alert_at")
        .maybeSingle();
      const lastAlertAt = (alertFlag?.value as any)?.at as string | undefined;
      const minsSinceLastAlert = lastAlertAt
        ? Math.floor((Date.now() - new Date(lastAlertAt).getTime()) / 60000)
        : 9999;

      if (minsSinceLastAlert > 360) {
        // ADMIN-ONLY alert. Previously this fanned out via tgBroadcast to
        // every subscriber — embarrassing and useless for them. Now sends
        // only to TELEGRAM_ADMIN_CHAT_ID (set in Vercel env). If unset,
        // the alert is silently skipped — subscribers should never see this.
        const adminChatId = process.env.TELEGRAM_ADMIN_CHAT_ID;
        const alertText = [
          `⚠️ <b>Birdeye credits likely exhausted</b>`,
          ``,
          `No new trades ingested in <b>${lastTradeMinAgo} min</b>. Poll-wallets is hitting the trader endpoint but getting empty/error responses.`,
          ``,
          `<b>Action:</b> rotate <code>BIRDEYE_API_KEY</code> in Vercel env, then redeploy.`,
          ``,
          `Daily CU resets at midnight UTC.`,
          ``,
          `Health: <a href="https://smart-money-sol.vercel.app/api/health">/api/health</a>`,
        ].join("\n");

        let sentTo: string | number | null = null;
        if (adminChatId) {
          const r = await tgSend({ text: alertText }, adminChatId);
          if (r.ok) sentTo = adminChatId;
          console.log(`[detect-signals] ⚠️ CU exhaustion alert → admin ${adminChatId} (lastTrade ${lastTradeMinAgo}m ago) ok=${r.ok}`);
        } else {
          console.log(`[detect-signals] ⚠️ CU exhaustion detected (lastTrade ${lastTradeMinAgo}m) — TELEGRAM_ADMIN_CHAT_ID not set, alert suppressed`);
        }
        await sbEarly.from("app_state").upsert({
          key: "last_cu_alert_at",
          value: { at: new Date().toISOString(), lastTradeMinAgo, sent_to: sentTo, admin_set: !!adminChatId }
        });
      }
    }
  } catch (e: any) {
    console.log(`[detect-signals] CU alert check failed: ${e.message}`);
  }

  // Detect clusters, elite single-wallet, sells, trending, stealth, graduations, AND holder bleed in parallel
  const [buyCandidates, sellCandidates, trendingCandidates, eliteCandidates, stealthCandidates, graduationCandidates, bleedCandidates] = await Promise.all([
    detectSignals("buy", stealthAddrs),
    detectSignals("sell"),
    detectTrendingSignals(),
    detectEliteSignals(),
    detectStealthAccumulation(),
    detectGraduations(),
    detectHolderBleed()
  ]);
  console.log(`[detect-signals] buy=${buyCandidates.length} sell=${sellCandidates.length} trending=${trendingCandidates.length} elite=${eliteCandidates.length} stealth=${stealthCandidates.length} graduation=${graduationCandidates.length} bleed=${bleedCandidates.length}`);
  buyCandidates.forEach(c => console.log(`  BUY   ${c.token_symbol || c.token_address.slice(0,8)} buyers=${c.buyer_count} ranks=[${c.buyer_ranks}] vol=$${Math.round(c.combined_volume_usd)}`));
  eliteCandidates.forEach(c => console.log(`  ELITE ${c.token_symbol || c.token_address.slice(0,8)} rank=${c.buyer_ranks[0]} vol=$${Math.round(c.combined_volume_usd)}`));
  stealthCandidates.forEach(c => console.log(`  STEALTH ${c.token_symbol || c.token_address.slice(0,8)} growth=+${c.growth_pct?.toFixed(1)}% holders=${c.old_holder_count}→${c.current_holder_count}`));
  graduationCandidates.forEach(c => console.log(`  GRAD  ${c.token_symbol || c.token_address.slice(0,8)}`));
  bleedCandidates.forEach(c => console.log(`  BLEED ${c.token_symbol || c.token_address.slice(0,8)} drop=${c.growth_pct?.toFixed(1)}% holders=${c.old_holder_count}→${c.current_holder_count}`));

  // Merge: elite & trending that aren't already in buy candidates
  const buyAddresses = new Set(buyCandidates.map(c => c.token_address));
  const newTrending = trendingCandidates.filter(c => !buyAddresses.has(c.token_address));
  const newElite = eliteCandidates.filter(c => !buyAddresses.has(c.token_address));
  // Stealth must not overlap with anything else (the detector already filters
  // recent-cluster tokens, but defense-in-depth here)
  const allOtherAddrs = new Set([...buyCandidates, ...trendingCandidates, ...eliteCandidates].map(c => c.token_address));
  const newStealth = stealthCandidates.filter(c => !allOtherAddrs.has(c.token_address));
  // Graduations are independent of cluster gates — a token can both graduate
  // AND be receiving smart-money buys; that's valuable.

  const [buyIds, sellIds, trendIds, eliteIds, stealthIds, gradIds, bleedIds] = await Promise.all([
    persistSignals(buyCandidates, "buy", stealthAddrs),
    persistSignals(sellCandidates, "sell"),
    persistSignals(newTrending, "buy", stealthAddrs),
    persistSignals(newElite, "buy", stealthAddrs),
    persistSignals(newStealth, "stealth"),
    persistSignals(graduationCandidates, "graduation"),
    persistSignals(bleedCandidates, "bleed")
  ]);
  console.log(`[detect-signals] persisted buy=${buyIds.length} sell=${sellIds.length} trend=${trendIds.length} elite=${eliteIds.length} stealth=${stealthIds.length} grad=${gradIds.length} bleed=${bleedIds.length}`);
  const ids = [...buyIds, ...sellIds, ...trendIds, ...eliteIds, ...stealthIds, ...gradIds, ...bleedIds];

  // Post the new signals (highest score first)
  const sb = adminClient();
  const { data: newSigs } = await sb
    .from("signals")
    .select("*")
    .in("id", ids.length ? ids : [-1])
    .order("score", { ascending: false });

  const posted: any[] = [];
  // Helper: send a personal DM
  async function dm(chatId: string, text: string) {
    const t = process.env.TELEGRAM_BOT_TOKEN;
    if (!t) return;
    await fetch(`https://api.telegram.org/bot${t}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true })
    }).catch(() => {});
  }

  // Pre-fetch alert rules + watchlists once
  const { data: rules } = await sb.from("alert_rules").select("*");
  const { data: watches } = await sb.from("watchlist").select("chat_id, token_address");

  for (const s of newSigs || []) {
    // STEALTH EXIT composite alert: when a bleed fires on a token that already
    // has an active stealth signal, prepend a special "stealth exit" message
    // before the regular bleed alert. Symmetric to the cross-validation entry
    // pattern (stealth → cluster) — "stealth caught entry, bleed signals exit".
    if ((s as any).kind === "bleed" && stealthAddrs.has((s as any).token_address)) {
      const exitPayload = buildStealthExitAlert(s as any);
      const exitSent = await tgBroadcast(exitPayload);
      console.log(`[detect-signals] 🚨🦅 STEALTH EXIT alert ${(s as any).token_symbol} → ${exitSent} chats`);
      // Brief pause so the exit alert renders before the bleed signal card
      await new Promise((r) => setTimeout(r, 1500));
    }

    // FIRST STEALTH SIGNAL EVER — broadcast a one-time celebration to Telegram
    // BEFORE the regular alert. Gated by app_state.first_stealth_telegram_at
    // so it only fires once across the whole product lifetime.
    if ((s as any).kind === "stealth") {
      const { data: tgFirstFlag } = await sb
        .from("app_state")
        .select("value")
        .eq("key", "first_stealth_telegram_at")
        .maybeSingle();
      if (!tgFirstFlag?.value) {
        const celebPayload = buildFirstStealthCelebration(s as any);
        const celebSent = await tgBroadcast(celebPayload);
        console.log(`[detect-signals] 🦅 FIRST STEALTH celebration → ${celebSent} chats`);
        await sb.from("app_state").upsert({
          key: "first_stealth_telegram_at",
          value: { at: new Date().toISOString(), signal_id: s.id, sent_to: celebSent }
        });
        // Brief pause so the celebration message renders before the alert hits
        await new Promise((r) => setTimeout(r, 1500));
      }
    }

    const payload = await buildSignalPayloadWithAi(s as any);
    // Pass score so tgBroadcast can gate the public channel against
    // TELEGRAM_CHANNEL_MIN_SCORE while still delivering to DM subscribers.
    const sent = await tgBroadcast(payload, { score: (s as any).score });
    console.log(`[detect-signals] tgBroadcast ${(s as any).token_symbol || s.id} → ${sent} chats received`);
    if (sent > 0) {
      await sb.from("posts").insert({ signal_id: s.id, channel: "telegram" });
    }
    // Mirror to Discord webhooks
    discordBroadcast(formatDiscordEmbed(s as any)).catch(() => {});

    // Fan out to watchlist matches
    const watchedBy = (watches || []).filter((w: any) => w.token_address === (s as any).token_address);
    for (const w of watchedBy) {
      await dm(
        w.chat_id,
        `📌 <b>Watchlist hit:</b> $${(s as any).token_symbol || (s as any).token_address.slice(0, 6)} got a signal (score ${Math.round((s as any).score)})\n\nhttps://smart-money-sol.vercel.app/signal/${s.id}`
      );
    }

    // Fan out to alert rules
    const liq = (s as any).meta?.liquidity || 0;
    const top = (s as any).meta?.topHolderPct || 0;
    const tier = liq < 1000 || top >= 90 ? "risky" : liq < 50000 || top >= 50 ? "caution" : "safe";
    const tierRank: Record<string, number> = { safe: 0, caution: 1, risky: 2 };
    for (const r of (rules || []) as any[]) {
      if ((s as any).score < r.min_score) continue;
      if (tierRank[tier] > tierRank[r.max_risk]) continue;
      if (r.kind !== "any" && r.kind !== ((s as any).kind || "buy")) continue;
      if ((s as any).buyer_count < r.min_buyers) continue;
      await dm(
        r.chat_id,
        `🎯 <b>Alert match #${r.id}${r.name ? ` (${r.name})` : ""}</b>\n\nhttps://smart-money-sol.vercel.app/signal/${s.id}\n$${(s as any).token_symbol || ""} · score ${Math.round((s as any).score)} · ${(s as any).buyer_count} buyers`
      );
    }

    // X posting: ONLY high-conviction signals worth showing the world.
    // Hard gates (all must pass):
    //   - Score >= 60 (STRONG or CONVICTION tier only — no MONITOR/WATCH)
    //   - Real liquidity (>= $10k currently, not just at signal time)
    //   - Real market cap (>= $50k)
    //   - Real symbol (not address-slice fallback)
    //   - Cluster (2+ buyers) OR top-15 elite single
    //   - Daily cap to control credit spend
    const minScore = parseFloat(process.env.X_MIN_SCORE || "60");
    const dailyLimit = parseInt(process.env.X_DAILY_LIMIT || "8");
    const sigAny = s as any;
    const isStealth = sigAny.kind === "stealth";
    // Cold-start contest gates: bonding-curve pump.fun tokens have $0 liq
    // until graduation, so allow zero-liq when mcap proves the token is real.
    // X_MIN_LIQUIDITY/X_MIN_MARKETCAP env overrides for tightening post-contest.
    const xMinLiq = parseFloat(process.env.X_MIN_LIQUIDITY || "0");
    const xMinMcap = parseFloat(process.env.X_MIN_MARKETCAP || "25000");
    const liqOk = sigAny.meta?.liquidity != null && sigAny.meta.liquidity >= xMinLiq;
    const mcapOk = sigAny.meta?.marketCap != null && sigAny.meta.marketCap >= xMinMcap;
    const symbolOk = sigAny.token_symbol && !sigAny.token_address?.startsWith(sigAny.token_symbol);
    const buyerRanks: number[] = sigAny.meta?.buyerRanks || sigAny.buyer_ranks || [];
    const minRank = buyerRanks.length ? Math.min(...buyerRanks) : 9999;
    // Stealth: conviction = holder growth >= STEALTH_X_MIN_GROWTH (default 5% during contest cold-start;
    // raise to 15% after first fire for production-quality stealth posts on X).
    const stealthGrowth = sigAny.meta?.stealthGrowthPct || 0;
    const stealthXMinGrowth = parseFloat(process.env.STEALTH_X_MIN_GROWTH || "3");
    // Cold-start contest gate: any cluster (1+ buyers) OR a top-25 wallet
    // counts as conviction. Tighten to top-15 + 2+ buyers post-contest.
    const xMinSingleRank = parseInt(process.env.X_MIN_SINGLE_RANK || "25");
    const convictionOk = isStealth ? stealthGrowth >= stealthXMinGrowth : (sigAny.buyer_count >= 2 || minRank <= xMinSingleRank);
    const qualityOk = liqOk && mcapOk && symbolOk && convictionOk;

    // Re-enabled after user raised their X dev portal spend cap.
    // Defensive opt-out: set X_DISABLE_UNTIL_RESET=1 in env to skip X posts
    // (e.g., if cap fills again).
    const xDisabled = process.env.X_DISABLE_UNTIL_RESET === "1";

    if (!xDisabled && s.score >= minScore && qualityOk) {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { count } = await sb
        .from("posts")
        .select("*", { count: "exact", head: true })
        .eq("channel", "x")
        .gte("posted_at", since);
      if ((count || 0) < dailyLimit) {
        // FIRST STEALTH SIGNAL EVER → 3-tweet contest celebration thread.
        // Subsequent stealth + normal signals use the regular formatter.
        const { data: firstFlag } = await sb
          .from("app_state")
          .select("value")
          .eq("key", "first_stealth_posted_at")
          .maybeSingle();
        const alreadyPostedFirstStealth = !!firstFlag?.value;

        if (isStealth && !alreadyPostedFirstStealth) {
          const thread = formatXFirstStealthThread(sigAny);
          const results = await xPostThread(thread);
          const okResults = results.filter((r) => r.ok);
          if (okResults.length > 0) {
            // Persist all successful tweets so daily-cap accounting is correct.
            for (const r of okResults) {
              await sb.from("posts").insert({ signal_id: s.id, channel: "x", external_id: r.id });
            }
            // Set the flag — never post the celebration thread again, even if
            // this run only got 1 of 3 tweets up.
            await sb.from("app_state").upsert({
              key: "first_stealth_posted_at",
              value: { at: new Date().toISOString(), signal_id: s.id, tweets_posted: okResults.length }
            });
            console.log(`[detect-signals] 🦅 FIRST STEALTH thread posted: ${okResults.length}/3 tweets · ${sigAny.token_symbol}`);
          } else {
            console.log(`[detect-signals] first stealth thread FAILED — ${results[0]?.error}`);
          }
        } else {
          const xRes = await xPost(formatXSignal(sigAny));
          if (xRes.ok) {
            await sb.from("posts").insert({ signal_id: s.id, channel: "x", external_id: xRes.id });
            console.log(`[detect-signals] X posted ${sigAny.token_symbol} score=${s.score.toFixed(0)} liq=$${sigAny.meta.liquidity} mcap=$${sigAny.meta.marketCap}${isStealth ? " (stealth)" : ""}`);
          }
        }
      }
    } else if (s.score >= minScore) {
      console.log(`[detect-signals] X skipped ${sigAny.token_symbol || sigAny.token_address.slice(0,8)} — quality gate failed (liq:${liqOk} mcap:${mcapOk} sym:${symbolOk} conv:${convictionOk})`);
    }
    posted.push({ id: s.id, symbol: s.token_symbol, score: s.score });

    // Web push (fire-and-forget, needs VAPID keys)
    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
      const sym = (s as any).token_symbol || (s as any).token_address?.slice(0, 6);
      fetch(`${process.env.NEXT_PUBLIC_APP_URL || "https://smart-money-sol.vercel.app"}/api/push/broadcast`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${process.env.CRON_SECRET || ""}`
        },
        body: JSON.stringify({
          payload: {
            title: `🚨 $${sym} — score ${Math.round((s as any).score)}`,
            body: `${(s as any).buyer_count} smart wallets bought. Tap to view.`,
            url: `https://smart-money-sol.vercel.app/signal/${s.id}`,
            tag: `signal-${s.id}`
          }
        })
      }).catch(() => {});
    }
  }

  // Diagnostic: count active TG subscribers so we know whether broadcasts have an audience
  const { count: subCount } = await sb
    .from("subscriptions")
    .select("*", { count: "exact", head: true })
    .eq("wallet", "*");

  // FINAL heartbeat overwrite — includes candidate/persisted counts so the
  // dashboard can show "cron fired but market quiet" vs "cron not firing".
  // The "started" heartbeat written at the top is replaced here on success.
  await sb.from("app_state").upsert({
    key: "last_detect_signals",
    value: {
      at: new Date().toISOString(),
      status: "completed",
      candidates: buyCandidates.length + sellCandidates.length + stealthCandidates.length + eliteCandidates.length + graduationCandidates.length + bleedCandidates.length,
      persisted: ids.length
    }
  });

  return NextResponse.json({
    ok: true,
    candidates: buyCandidates.length + sellCandidates.length,
    persisted: ids.length,
    telegramSubscribers: subCount || 0,
    posted,
    // Per-detector counts so we can see why each kind fires (or doesn't).
    detector_breakdown: {
      buy_candidates: buyCandidates.length,
      sell_candidates: sellCandidates.length,
      trending_candidates: trendingCandidates.length,
      elite_candidates: eliteCandidates.length,
      stealth_candidates: stealthCandidates.length,
      graduation_candidates: graduationCandidates.length,
      bleed_candidates: bleedCandidates.length,
      bleed_persisted: bleedIds.length,
      stealth_persisted: stealthIds.length,
      graduation_persisted: gradIds.length
    }
  });
}
