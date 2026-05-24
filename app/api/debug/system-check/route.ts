/**
 * GET /api/debug/system-check
 *
 * One-shot dashboard endpoint for "is everything actually working?"
 *
 * Runs all the checks I'd otherwise have to do manually:
 *  - signal pipeline (last fire, 1h/24h/7d counts, by-kind)
 *  - wallet polling (last poll, stale wallet count)
 *  - cron heartbeats inferred from side-effects (poll-wallets via wallets.last_polled_at,
 *    detect-signals via signals.detected_at, pump-scan via holder_snapshots growth, etc.)
 *  - integrations: Telegram subscribers + last broadcast, X tokens, Discord webhooks
 *  - upstream APIs: Birdeye (cheap probe), Helius (RPC probe), DexScreener
 *  - DB read latency
 *
 * Designed to be safe to call from any machine. Auth: DEBUG_KEY.
 * Use ?format=html for a browser-friendly view.
 */
import { NextRequest, NextResponse } from "next/server";
import { publicClient, adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Status = "ok" | "warn" | "fail" | "unknown";
type Check = { name: string; status: Status; detail: string; meta?: Record<string, unknown> };

function tone(s: Status): string {
  return s === "ok" ? "🟢" : s === "warn" ? "🟡" : s === "fail" ? "🔴" : "⚪";
}

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!process.env.DEBUG_KEY || auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const u = new URL(req.url);
  const format = u.searchParams.get("format") || "json";
  const t0 = Date.now();

  const sb = adminClient();
  const pub = publicClient();

  const checks: Check[] = [];
  const now = Date.now();

  // Helper to bucket "minutes ago" into a status
  const ageStatus = (minAgo: number | null, warnAfter: number, failAfter: number): Status =>
    minAgo == null ? "unknown" : minAgo > failAfter ? "fail" : minAgo > warnAfter ? "warn" : "ok";

  const fmtAge = (min: number | null): string => {
    if (min == null) return "—";
    if (min < 1) return "just now";
    if (min < 60) return `${min}m ago`;
    if (min < 1440) return `${Math.round(min / 60)}h ago`;
    return `${Math.round(min / 1440)}d ago`;
  };

  // Run all checks in parallel where possible.
  const results = await Promise.allSettled([
    // 1. Signal pipeline — split into TWO rows:
    //    (a) detect-signals cron firing (from app_state heartbeat)
    //    (b) signals actually persisting (from signals.detected_at)
    //    Distinguishes "cron alive but market quiet" from "cron dead".
    (async (): Promise<Check[]> => {
      const since1h = new Date(now - 60 * 60 * 1000).toISOString();
      const since24h = new Date(now - 24 * 60 * 60 * 1000).toISOString();
      const since7d = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
      const [{ count: c1h }, { count: c24h }, { count: c7d }, { data: last }, { data: byKind }, { data: hb }] = await Promise.all([
        sb.from("signals").select("*", { count: "exact", head: true }).gte("detected_at", since1h),
        sb.from("signals").select("*", { count: "exact", head: true }).gte("detected_at", since24h),
        sb.from("signals").select("*", { count: "exact", head: true }).gte("detected_at", since7d),
        sb.from("signals").select("id, kind, token_symbol, score, detected_at").order("detected_at", { ascending: false }).limit(1),
        sb.from("signals").select("kind").gte("detected_at", since24h),
        sb.from("app_state").select("value").eq("key", "last_detect_signals").maybeSingle()
      ]);
      const lastAt = last?.[0]?.detected_at ? new Date(last[0].detected_at).getTime() : null;
      const lastMinAgo = lastAt ? Math.round((now - lastAt) / 60000) : null;
      const kindCounts: Record<string, number> = {};
      for (const r of byKind || []) kindCounts[(r as any).kind || "buy"] = (kindCounts[(r as any).kind || "buy"] || 0) + 1;

      const hbV = (hb?.value as any) || null;
      const hbAt = hbV?.at ? new Date(hbV.at).getTime() : null;
      const hbMinAgo = hbAt ? Math.round((now - hbAt) / 60000) : null;

      return [
        // Cron firing health — should run every 5-15 min via pump-scan + refresh-prices kicks
        {
          name: "Detect-signals cron",
          status: hbMinAgo == null ? "unknown" : hbMinAgo > 30 ? "fail" : hbMinAgo > 20 ? "warn" : "ok",
          detail: hbMinAgo == null
            ? "Heartbeat missing (cron hasn't fired since heartbeat was added — wait ~15 min)"
            : `Last run ${fmtAge(hbMinAgo)} · ${hbV?.candidates || 0} candidates, ${hbV?.persisted || 0} persisted`,
          meta: { last_min_ago: hbMinAgo, last_candidates: hbV?.candidates, last_persisted: hbV?.persisted }
        },
        // Signal output health — actual signals persisted to DB
        {
          name: "Signals persisted",
          status: ageStatus(lastMinAgo, 120, 240),
          detail: lastMinAgo == null
            ? "No signals on record"
            : `Last signal ${fmtAge(lastMinAgo)} — $${last?.[0]?.token_symbol || "?"} (score ${Math.round(last?.[0]?.score || 0)}) · ${c1h || 0}/1h · ${c24h || 0}/24h · ${c7d || 0}/7d`,
          meta: { last_min_ago: lastMinAgo, signals_1h: c1h, signals_24h: c24h, signals_7d: c7d, by_kind_24h: kindCounts }
        }
      ];
    })(),

    // 2. Wallet polling
    (async (): Promise<Check[]> => {
      const since30m = new Date(now - 30 * 60 * 1000).toISOString();
      const [{ count: total }, { count: recent }, { data: lastPoll }] = await Promise.all([
        sb.from("wallets").select("*", { count: "exact", head: true }),
        sb.from("wallets").select("*", { count: "exact", head: true }).gte("last_polled_at", since30m),
        sb.from("wallets").select("last_polled_at, address").order("last_polled_at", { ascending: false }).limit(1)
      ]);
      const lastAt = lastPoll?.[0]?.last_polled_at ? new Date(lastPoll[0].last_polled_at).getTime() : null;
      const lastMinAgo = lastAt ? Math.round((now - lastAt) / 60000) : null;
      const polledPct = total ? Math.round(((recent || 0) / total) * 100) : 0;
      return [
        {
          name: "Wallet poller",
          status: ageStatus(lastMinAgo, 15, 60),
          detail: `Last poll ${fmtAge(lastMinAgo)} · ${polledPct}% of ${total} wallets polled in last 30m`,
          meta: { last_min_ago: lastMinAgo, total_wallets: total, polled_last_30m: recent }
        }
      ];
    })(),

    // 3. Trade ingestion
    (async (): Promise<Check[]> => {
      const since24h = new Date(now - 24 * 60 * 60 * 1000).toISOString();
      const [{ count }, { data: lastTrade }] = await Promise.all([
        sb.from("trades").select("*", { count: "exact", head: true }).gte("block_time", since24h),
        sb.from("trades").select("block_time").order("block_time", { ascending: false }).limit(1)
      ]);
      const lastAt = lastTrade?.[0]?.block_time ? new Date(lastTrade[0].block_time).getTime() : null;
      const lastMinAgo = lastAt ? Math.round((now - lastAt) / 60000) : null;
      return [
        {
          name: "Trade ingestion",
          status: ageStatus(lastMinAgo, 30, 240),
          detail: `Last trade ${fmtAge(lastMinAgo)} · ${(count || 0).toLocaleString()} trades in 24h`,
          meta: { last_min_ago: lastMinAgo, trades_24h: count }
        }
      ];
    })(),

    // 4. Price refresh — read `last_price_refresh` heartbeat from app_state
    (async (): Promise<Check[]> => {
      const { data } = await sb.from("app_state").select("value").eq("key", "last_price_refresh").maybeSingle();
      const v = (data?.value as any) || null;
      const at = v?.at as string | undefined;
      const ts = at ? new Date(at).getTime() : null;
      const lastMinAgo = ts ? Math.round((now - ts) / 60000) : null;
      // Runs every 15 min by design; warn after 30m, fail after 60m
      return [
        {
          name: "Price refresh worker",
          status: lastMinAgo == null ? "unknown" : lastMinAgo > 60 ? "fail" : lastMinAgo > 30 ? "warn" : "ok",
          detail: lastMinAgo == null
            ? "Heartbeat missing — never ran since heartbeat was added (or stale code)"
            : `Last run ${fmtAge(lastMinAgo)} · ${v?.fetched || 0} prices fetched, ${v?.written || 0} written`,
          meta: { last_min_ago: lastMinAgo, ...((v?.sources as any) || {}) }
        }
      ];
    })(),

    // 5. Pump.fun scan — read `last_pump_scan` heartbeat, fall back to
    //    deriving from holder_snapshots if heartbeat missing (first deploy).
    (async (): Promise<Check[]> => {
      const [{ data: hb }, { data: snapData }] = await Promise.all([
        sb.from("app_state").select("value").eq("key", "last_pump_scan").maybeSingle(),
        sb.from("app_state").select("value").eq("key", "holder_snapshots").maybeSingle()
      ]);
      const snaps = snapData?.value && typeof snapData.value === "object" ? (snapData.value as Record<string, any>) : {};
      const tokens = Object.keys(snaps).length;
      const v = (hb?.value as any) || null;
      const at = v?.at as string | undefined;
      const ts = at ? new Date(at).getTime() : null;
      const lastMinAgo = ts ? Math.round((now - ts) / 60000) : null;
      return [
        {
          name: "Pump-scan / stealth snapshots",
          status: lastMinAgo == null ? "unknown" : lastMinAgo > 30 ? "fail" : lastMinAgo > 15 ? "warn" : "ok",
          detail: lastMinAgo == null
            ? `${tokens} tokens tracked · heartbeat missing (pump-scan cron may not have run since heartbeat was added)`
            : `${tokens} tokens · last run ${fmtAge(lastMinAgo)} · ${v?.mints_found || 0} fresh mints, ${v?.added || 0} added`,
          meta: { tokens_in_pool: tokens, last_min_ago: lastMinAgo }
        }
      ];
    })(),

    // 6. AI digest heartbeat
    (async (): Promise<Check[]> => {
      const { data } = await sb.from("app_state").select("value").eq("key", "last_ai_digest").maybeSingle();
      const at = (data?.value as any)?.at as string | undefined;
      const ts = at ? new Date(at).getTime() : null;
      const lastMinAgo = ts ? Math.round((now - ts) / 60000) : null;
      // Daily cron; warn after 30h, fail after 48h
      return [
        {
          name: "Daily AI digest",
          status: lastMinAgo == null ? "unknown" : lastMinAgo > 2880 ? "fail" : lastMinAgo > 1800 ? "warn" : "ok",
          detail: lastMinAgo == null
            ? "Never fired (or app_state key missing)"
            : `Last digest ${fmtAge(lastMinAgo)}`,
          meta: { last_min_ago: lastMinAgo, last_at: at }
        }
      ];
    })(),

    // 7a. BROADCASTS_PAUSED kill-switch state (admin-only mode indicator)
    (async (): Promise<Check[]> => {
      const paused = process.env.BROADCASTS_PAUSED === "true";
      return [
        {
          name: "Public broadcast paths",
          status: paused ? "warn" : "ok",
          detail: paused
            ? "🔇 PAUSED — DM subs, channel, Discord, X auto-post all suppressed. Admin alerts + manual /api/debug/post-tweet still fire. Unset BROADCASTS_PAUSED to resume."
            : "Live — DM subs + channel + Discord + X auto-post all fanning out normally"
        }
      ];
    })(),

    // 7. Telegram integration — TELEGRAM_BOT_TOKEN env + subscriptions table (wallet='*')
    (async (): Promise<Check[]> => {
      const tokenOk = !!process.env.TELEGRAM_BOT_TOKEN;
      const adminChatSet = !!process.env.TELEGRAM_ADMIN_CHAT_ID;
      const { count: subs } = await sb
        .from("subscriptions")
        .select("*", { count: "exact", head: true })
        .eq("wallet", "*");
      const channelMin = process.env.TELEGRAM_CHANNEL_MIN_SCORE
        ? parseFloat(process.env.TELEGRAM_CHANNEL_MIN_SCORE)
        : null;
      const channelOn = !!process.env.TELEGRAM_CHANNEL_ID;
      const channelPolicy = !channelOn
        ? "channel off"
        : channelMin == null
          ? "all signals"
          : `signals score ≥ ${channelMin}`;
      return [
        {
          name: "Telegram broadcast",
          status: !tokenOk ? "fail" : (subs || 0) === 0 ? "warn" : "ok",
          detail: !tokenOk
            ? "TELEGRAM_BOT_TOKEN missing"
            : `${subs || 0} DM subscriber${subs === 1 ? "" : "s"} + channel (${channelPolicy})`,
          meta: { subscribers: subs, channel_id_set: channelOn, channel_min_score: channelMin }
        },
        {
          name: "Admin alert routing",
          status: adminChatSet ? "ok" : "warn",
          detail: adminChatSet
            ? "TELEGRAM_ADMIN_CHAT_ID set — ops alerts (Birdeye CU exhaustion, etc.) go to admin only"
            : "TELEGRAM_ADMIN_CHAT_ID NOT set — ops alerts will be silently suppressed (good for subscribers, bad for you missing alerts). DM @userinfobot to get your chat_id, then add to Vercel env.",
          meta: { admin_chat_set: adminChatSet }
        }
      ];
    })(),

    // 8. X / Twitter integration
    (async (): Promise<Check[]> => {
      const { data: tok } = await sb.from("app_state").select("value").eq("key", "x_tokens").maybeSingle();
      const hasTokens = !!(tok?.value as any)?.access_token;
      return [
        {
          name: "X / Twitter auto-post",
          status: hasTokens ? "ok" : "warn",
          detail: hasTokens
            ? "Access tokens present, auto-refresh wired"
            : "No X tokens in app_state — re-auth via /api/x/oauth/start",
          meta: { has_tokens: hasTokens }
        }
      ];
    })(),

    // 9. Discord webhooks
    (async (): Promise<Check[]> => {
      const { count } = await sb.from("discord_hooks").select("*", { count: "exact", head: true });
      return [
        {
          name: "Discord webhooks",
          status: (count || 0) === 0 ? "warn" : "ok",
          detail: `${count || 0} webhook${count === 1 ? "" : "s"} registered`,
          meta: { hooks: count }
        }
      ];
    })(),

    // 10. Birdeye API (cheap probe)
    (async (): Promise<Check[]> => {
      if (!process.env.BIRDEYE_API_KEY) {
        return [{ name: "Birdeye Data API", status: "fail", detail: "BIRDEYE_API_KEY not set" }];
      }
      try {
        // Cheapest endpoint: /defi/price for SOL — costs 1 CU.
        const res = await fetch("https://public-api.birdeye.so/defi/price?address=So11111111111111111111111111111111111111112", {
          headers: {
            "x-api-key": process.env.BIRDEYE_API_KEY,
            "x-chain": "solana"
          }
        });
        if (!res.ok) {
          const t = await res.text().catch(() => "");
          const cuExhausted = t.includes("Compute units usage limit exceeded");
          return [{
            name: "Birdeye Data API",
            status: cuExhausted ? "fail" : "warn",
            detail: cuExhausted
              ? "CU limit exceeded — rotate BIRDEYE_API_KEY"
              : `HTTP ${res.status}: ${t.slice(0, 120)}`,
            meta: { http: res.status }
          }];
        }
        const j = await res.json();
        return [{
          name: "Birdeye Data API",
          status: "ok",
          detail: `SOL price probe OK · $${j?.data?.value?.toFixed(2) || "?"}`
        }];
      } catch (e: any) {
        return [{ name: "Birdeye Data API", status: "fail", detail: `Network: ${String(e?.message || e).slice(0, 100)}` }];
      }
    })(),

    // 11. Helius RPC
    (async (): Promise<Check[]> => {
      const key = process.env.HELIUS_API_KEY;
      if (!key) return [{ name: "Helius RPC", status: "warn", detail: "HELIUS_API_KEY not set (may be fine if Birdeye is primary)" }];
      try {
        const url = `https://mainnet.helius-rpc.com/?api-key=${key}`;
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" })
        });
        if (!res.ok) {
          return [{ name: "Helius RPC", status: "warn", detail: `HTTP ${res.status}` }];
        }
        const j = await res.json();
        return [{
          name: "Helius RPC",
          status: j?.result ? "ok" : "warn",
          detail: j?.result ? `getSlot OK · slot ${j.result}` : "Empty result"
        }];
      } catch (e: any) {
        return [{ name: "Helius RPC", status: "fail", detail: `Network: ${String(e?.message || e).slice(0, 100)}` }];
      }
    })(),

    // 12. DexScreener (fallback path)
    (async (): Promise<Check[]> => {
      try {
        const res = await fetch("https://api.dexscreener.com/latest/dex/tokens/So11111111111111111111111111111111111111112");
        return [{
          name: "DexScreener",
          status: res.ok ? "ok" : "warn",
          detail: res.ok ? "Fallback path responsive" : `HTTP ${res.status}`
        }];
      } catch (e: any) {
        return [{ name: "DexScreener", status: "warn", detail: `Network: ${String(e?.message || e).slice(0, 80)}` }];
      }
    })(),

    // 13. DB read latency
    (async (): Promise<Check[]> => {
      const start = Date.now();
      await sb.from("wallets").select("address", { count: "exact", head: true });
      const ms = Date.now() - start;
      return [{
        name: "Postgres read latency",
        status: ms > 1500 ? "warn" : ms > 5000 ? "fail" : "ok",
        detail: `${ms}ms for a count query`,
        meta: { ms }
      }];
    })(),

    // 14. Public client (PostgREST) — used for unauthenticated reads
    (async (): Promise<Check[]> => {
      if (!pub) return [{ name: "PostgREST anon client", status: "warn", detail: "publicClient unavailable in this env" }];
      try {
        const { error } = await pub.from("signals").select("id").limit(1);
        return [{
          name: "PostgREST anon client",
          status: error ? "fail" : "ok",
          detail: error ? `${error.code} ${error.message}` : "anon read working (dashboard + API v1 path)"
        }];
      } catch (e: any) {
        return [{ name: "PostgREST anon client", status: "fail", detail: String(e?.message || e).slice(0, 120) }];
      }
    })()
  ]);

  for (const r of results) {
    if (r.status === "fulfilled") checks.push(...r.value);
    else checks.push({ name: "Unknown check", status: "fail", detail: String(r.reason).slice(0, 200) });
  }

  // Overall rollup
  const counts = { ok: 0, warn: 0, fail: 0, unknown: 0 };
  for (const c of checks) counts[c.status]++;
  const overall: Status = counts.fail > 0 ? "fail" : counts.warn > 2 ? "warn" : counts.warn > 0 ? "warn" : "ok";

  const payload = {
    ok: overall !== "fail",
    status: overall,
    fetched_at: new Date().toISOString(),
    elapsed_ms: Date.now() - t0,
    counts,
    checks
  };

  if (format === "html") {
    return new NextResponse(renderHtml(payload), {
      headers: { "content-type": "text/html; charset=utf-8" }
    });
  }
  return NextResponse.json(payload);
}

function renderHtml(p: {
  status: Status;
  fetched_at: string;
  elapsed_ms: number;
  counts: { ok: number; warn: number; fail: number; unknown: number };
  checks: Check[];
}): string {
  const headColor = p.status === "ok" ? "#22c55e" : p.status === "warn" ? "#f59e0b" : "#ef4444";
  const rows = p.checks.map((c) => {
    const color = c.status === "ok" ? "#22c55e" : c.status === "warn" ? "#f59e0b" : c.status === "fail" ? "#ef4444" : "#666";
    return `<tr>
      <td style="padding:10px;border-bottom:1px solid #222;color:${color};font-weight:700;width:14px">${tone(c.status)}</td>
      <td style="padding:10px;border-bottom:1px solid #222;font-weight:600">${c.name}</td>
      <td style="padding:10px;border-bottom:1px solid #222;color:#bbb">${c.detail}</td>
    </tr>`;
  }).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>SMS · system check</title>
<meta http-equiv="refresh" content="60">
<style>body{font:13px ui-monospace,Menlo,monospace;background:#0a0a14;color:#e7e7ee;padding:24px;max-width:1100px;margin:0 auto}
.head{display:flex;align-items:center;gap:14px;margin-bottom:18px}
.dot{width:14px;height:14px;border-radius:50%;background:${headColor};box-shadow:0 0 18px ${headColor}}
.status{font-size:22px;font-weight:700;color:${headColor};text-transform:uppercase;letter-spacing:1px}
.muted{color:#777}
table{width:100%;border-collapse:collapse;margin-top:14px;background:#11111a;border:1px solid #222;border-radius:10px;overflow:hidden}
th{padding:10px;text-align:left;border-bottom:1px solid #444;background:#0e0e18;font-weight:600;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:#8a8a99}
.summary{display:flex;gap:18px;margin:10px 0}
.summary div{padding:6px 12px;border-radius:6px;background:#11111a;border:1px solid #222}
.note{margin-top:24px;color:#888;font-size:11px}</style></head>
<body>
<div class="head">
  <div class="dot"></div>
  <div class="status">${p.status}</div>
  <div class="muted">SMS · system check · fetched ${new Date(p.fetched_at).toUTCString()} · ${p.elapsed_ms}ms · auto-refresh 60s</div>
</div>
<div class="summary">
  <div>🟢 ${p.counts.ok}</div>
  <div>🟡 ${p.counts.warn}</div>
  <div>🔴 ${p.counts.fail}</div>
  ${p.counts.unknown ? `<div>⚪ ${p.counts.unknown}</div>` : ""}
</div>
<table>
<thead><tr><th></th><th>Subsystem</th><th>Status</th></tr></thead>
<tbody>
${rows}
</tbody></table>
<div class="note">Bookmark this URL. Auto-refreshes every 60s when you keep the tab open. 🔴 = something needs attention, 🟡 = soft warning (often non-blocking), 🟢 = healthy.</div>
</body></html>`;
}
