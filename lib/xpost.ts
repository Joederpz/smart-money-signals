/**
 * X (Twitter) poster using OAuth 2.0 user-context tokens.
 *
 * Why OAuth 2.0: simpler than 1.0a (no HMAC), and that's what X dev portal
 * issues for "Web App / Confidential client" type apps.
 *
 * Token lifecycle: access tokens last ~2h. We persist the latest token+refresh
 * pair in a tiny `app_state` row in Supabase, and auto-refresh on 401.
 *
 * Free tier: 500 posts/month. Caller (detect-signals) gates by score + daily cap.
 */
import { adminClient } from "./db";

const TOKEN_URL = "https://api.twitter.com/2/oauth2/token";
const TWEET_URL = "https://api.twitter.com/2/tweets";

type TokenPair = { access_token: string; refresh_token: string };

async function getStoredTokens(): Promise<TokenPair | null> {
  try {
    const sb = adminClient();
    const { data } = await sb.from("app_state").select("value").eq("key", "x_tokens").maybeSingle();
    if (data?.value) return data.value as TokenPair;
  } catch {}
  // Fall back to env on cold start
  const access = process.env.X_OAUTH2_ACCESS_TOKEN;
  const refresh = process.env.X_OAUTH2_REFRESH_TOKEN;
  if (access && refresh) return { access_token: access, refresh_token: refresh };
  return null;
}

async function saveTokens(pair: TokenPair) {
  try {
    const sb = adminClient();
    await sb.from("app_state").upsert({ key: "x_tokens", value: pair });
  } catch {}
}

async function refreshTokens(refresh_token: string): Promise<TokenPair | null> {
  const clientId = process.env.X_OAUTH2_CLIENT_ID;
  const clientSecret = process.env.X_OAUTH2_CLIENT_SECRET;
  if (!clientId) return null;

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token,
    client_id: clientId
  });
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded"
  };
  if (clientSecret) {
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    headers.authorization = `Basic ${basic}`;
  }

  const res = await fetch(TOKEN_URL, { method: "POST", headers, body });
  if (!res.ok) {
    console.error("X token refresh failed", res.status, await res.text().catch(() => ""));
    return null;
  }
  const j = (await res.json()) as { access_token: string; refresh_token?: string };
  return {
    access_token: j.access_token,
    refresh_token: j.refresh_token || refresh_token
  };
}

export async function xPost(
  text: string,
  opts: { replyToId?: string; bypassPause?: boolean } = {}
): Promise<{ ok: boolean; skipped?: boolean; id?: string; error?: string }> {
  // KILL SWITCH: when BROADCASTS_PAUSED=true, X auto-posts are suppressed
  // UNLESS the caller explicitly passes bypassPause=true. Admin-triggered
  // manual posts via /api/debug/post-tweet set bypassPause so we can still
  // fire launch tweets / ad-hoc announcements while the auto fan-out is off.
  if (process.env.BROADCASTS_PAUSED === "true" && !opts.bypassPause) {
    console.log("[xPost] skipped — BROADCASTS_PAUSED=true (no bypass)");
    return { ok: true, skipped: true };
  }
  let tokens = await getStoredTokens();
  if (!tokens) return { ok: false, skipped: true };

  const body: any = { text };
  if (opts.replyToId) {
    body.reply = { in_reply_to_tweet_id: opts.replyToId };
  }

  const tryPost = async (accessToken: string) => {
    return fetch(TWEET_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify(body)
    });
  };

  let res = await tryPost(tokens.access_token);

  // 401 → access token expired, try one refresh + retry
  if (res.status === 401) {
    const refreshed = await refreshTokens(tokens.refresh_token);
    if (!refreshed) return { ok: false, error: "refresh failed" };
    tokens = refreshed;
    await saveTokens(tokens);
    res = await tryPost(tokens.access_token);
  }

  if (!res.ok) {
    const t = await res.text().catch(() => "");
    return { ok: false, error: `${res.status} ${t.slice(0, 200)}` };
  }
  const j = (await res.json()) as { data?: { id: string } };
  return { ok: true, id: j.data?.id };
}

/**
 * Authenticated GET against the X v2 API, reusing the same OAuth 2.0 tokens
 * as xPost (auto-refreshes on 401). Returns parsed JSON or { error } on
 * non-2xx.
 */
export async function xGet<T = unknown>(
  path: string
): Promise<{ ok: boolean; data?: T; status?: number; error?: string }> {
  let tokens = await getStoredTokens();
  if (!tokens) return { ok: false, error: "no_tokens" };

  const url = path.startsWith("http") ? path : `https://api.twitter.com${path}`;

  const tryGet = async (accessToken: string) =>
    fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });

  let res = await tryGet(tokens.access_token);
  if (res.status === 401) {
    const refreshed = await refreshTokens(tokens.refresh_token);
    if (!refreshed) return { ok: false, error: "refresh_failed" };
    tokens = refreshed;
    await saveTokens(tokens);
    res = await tryGet(tokens.access_token);
  }

  if (!res.ok) {
    const t = await res.text().catch(() => "");
    return { ok: false, status: res.status, error: `${res.status} ${t.slice(0, 240)}` };
  }
  const j = (await res.json()) as T;
  return { ok: true, status: res.status, data: j };
}

/**
 * Post a thread: an array of tweets, each replying to the previous.
 * Returns the array of {ok, id, error} per tweet.
 * If a tweet fails, subsequent tweets are skipped (no orphaned thread).
 */
export async function xPostThread(texts: string[]): Promise<Array<{ ok: boolean; id?: string; error?: string }>> {
  const results: Array<{ ok: boolean; id?: string; error?: string }> = [];
  let prevId: string | undefined;
  for (const text of texts) {
    const res = await xPost(text, { replyToId: prevId });
    results.push(res);
    if (!res.ok) break;
    prevId = res.id;
    // Tiny delay to avoid rapid-fire and ensure ordering
    await new Promise((r) => setTimeout(r, 800));
  }
  return results;
}

function fmtUsd(n: number): string {
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}k`;
  return `$${Math.round(n)}`;
}

function tierLabel(score: number): string {
  if (score >= 80) return "CONVICTION";
  if (score >= 60) return "STRONG";
  if (score >= 40) return "MONITOR";
  return "WATCH";
}

export function formatXSignal(s: {
  id?: number;
  token_symbol: string | null;
  token_address: string;
  score: number;
  buyer_count: number;
  combined_volume_usd: number;
  peak_pct?: number | null;
  meta?: any;
  kind?: "buy" | "sell" | "stealth" | "graduation" | "bleed";
}): string {
  const sym = s.token_symbol || s.token_address.slice(0, 6);
  const tier = tierLabel(s.score);
  const isExit = s.kind === "sell";
  const isStealth = s.kind === "stealth";
  const verb = isExit ? "sold" : "bought";

  // Stats line — only include if meta is real
  const statBits: string[] = [];
  if (s.meta?.liquidity) statBits.push(`Liq ${fmtUsd(s.meta.liquidity)}`);
  if (s.meta?.marketCap) statBits.push(`MC ${fmtUsd(s.meta.marketCap)}`);
  const statLine = statBits.length ? statBits.join(" · ") : "";

  // Always link to OUR signal page so X unfurls our token-specific OG card
  const url = s.id
    ? `https://smart-money-sol.vercel.app/signal/${s.id}?v=${Date.now()}`
    : `https://smart-money-sol.vercel.app`;

  // Stealth signals get their own copy — no buyer cluster, holder-growth driven
  if (isStealth) {
    const growth = s.meta?.stealthGrowthPct;
    const oldH = s.meta?.stealthOldHolders;
    const newH = s.meta?.stealthCurrentHolders;
    const growthLine = typeof growth === "number"
      ? `Holders ${oldH ?? "?"} → ${newH ?? "?"} (+${growth.toFixed(1)}%) — no smart-money cluster yet.`
      : `Holders rising fast — no smart-money cluster yet.`;
    return (
      `🦅 STEALTH ACCUMULATION · ${tier} · ${Math.round(s.score)}/100\n\n` +
      `$${sym} ${growthLine}\n` +
      (statLine ? `${statLine}\n` : "") +
      `\nPrice charts don't show accumulation. Holder retention does.\n` +
      `Built on @birdeye_data flow 👇\n` +
      `${url}`
    );
  }

  const buyerLine =
    s.buyer_count > 1
      ? `${s.buyer_count} elite Solana wallets ${verb} $${sym}`
      : `Elite Solana wallet ${verb} $${sym}`;

  const peakLine =
    s.peak_pct != null && s.peak_pct > 5 && !isExit
      ? `🏔 +${s.peak_pct.toFixed(0)}% peak\n`
      : "";

  return (
    `🚨 ${tier} · ${Math.round(s.score)}/100\n\n` +
    `${buyerLine} — ${fmtUsd(s.combined_volume_usd)} combined, last 60min\n` +
    (statLine ? `${statLine}\n` : "") +
    peakLine +
    `\nLive on @birdeye_data 👇\n` +
    `${url}`
  );
}

/**
 * THREE-TWEET THREAD for the very first stealth-accumulation signal we
 * ever fire. Posts as the celebration that we shipped a contest-relevant
 * product on Birdeye's Token Holder Chart API within days of its release.
 *
 * Used exactly once. detect-signals reads app_state.first_stealth_posted_at
 * to gate this; subsequent stealth signals use the standard formatXSignal.
 */
export function formatXFirstStealthThread(s: {
  id?: number;
  token_symbol: string | null;
  token_address: string;
  score: number;
  meta?: any;
}): string[] {
  const sym = s.token_symbol || s.token_address.slice(0, 6);
  const tier = tierLabel(s.score);
  const oldH = s.meta?.stealthOldHolders;
  const newH = s.meta?.stealthCurrentHolders;
  const growth = s.meta?.stealthGrowthPct;
  const url = s.id
    ? `https://smart-money-sol.vercel.app/signal/${s.id}?v=${Date.now()}`
    : `https://smart-money-sol.vercel.app`;

  const tweet1 =
    `🦅 FIRST EVER STEALTH ACCUMULATION SIGNAL · ${tier}\n\n` +
    `$${sym} Holders ${oldH ?? "?"} → ${newH ?? "?"}` +
    (typeof growth === "number" ? ` (+${growth.toFixed(1)}%)` : "") +
    ` — flat price, no smart-money cluster yet.\n\n` +
    `This is the pattern @birdeye_data's holder data exposes: retention before pump. We just caught it live.\n\n` +
    `${url}`;

  const tweet2 =
    `For @birdeye_data Build-In-Public Sprint 3.\n\n` +
    `Their Token Holder Chart API shipped May 7. We shipped a product on top of it May 8 — a real-time alert when holders accumulate quietly before any cluster forms.\n\n` +
    `24-hour turnaround. 3 signal types live: Cluster · Elite · Stealth.`;

  const tweet3 =
    `"Price charts don't show accumulation. Holder retention does." — @birdeye_data\n\n` +
    `Going forward this unlocks:\n` +
    `→ adoption curves at second-level precision\n` +
    `→ pre-cluster entry alerts\n` +
    `→ holder-bleed rug detection\n\n` +
    `Built on Birdeye → https://smart-money-sol.vercel.app`;

  return [tweet1, tweet2, tweet3];
}
