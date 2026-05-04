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

export async function xPost(text: string): Promise<{ ok: boolean; skipped?: boolean; id?: string; error?: string }> {
  let tokens = await getStoredTokens();
  if (!tokens) return { ok: false, skipped: true };

  const tryPost = async (accessToken: string) => {
    return fetch(TWEET_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ text })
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

export function formatXSignal(s: {
  token_symbol: string | null;
  token_address: string;
  score: number;
  buyer_count: number;
  combined_volume_usd: number;
}): string {
  const sym = s.token_symbol || s.token_address.slice(0, 6);
  const vol = `$${Math.round(s.combined_volume_usd).toLocaleString()}`;
  return (
    `🚨 SMART MONEY SIGNAL · Score ${s.score.toFixed(0)}/100\n\n` +
    `$${sym} — ${s.buyer_count} top Solana wallets just bought (${vol} combined, last 60min)\n\n` +
    `https://birdeye.so/token/${s.token_address}?chain=solana\n\n` +
    `#Solana #BirdeyeAPI`
  );
}
