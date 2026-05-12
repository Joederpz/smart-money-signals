/**
 * GET /api/v1/signals — Public REST endpoint for Smart Money Signals data.
 *
 * Lets other developers build on top of SMS without scraping. Returns paginated
 * signal data with optional filters. Light rate limiting via in-memory counter
 * (per-IP, sliding window) — no API key required for read access.
 *
 * Query params:
 *   ?limit=N         — page size (1-200, default 50)
 *   ?offset=N        — pagination (default 0)
 *   ?kind=K          — filter by signal kind (buy, sell, stealth, graduation, bleed)
 *   ?min_score=N     — minimum score
 *   ?since=ISO8601   — only signals after this timestamp
 *   ?token=ADDR      — only signals for a specific token address
 *
 * Response: { ok: true, data: Signal[], pagination: {...}, ratelimit: {...} }
 */
import { NextRequest, NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const dynamic = "force-dynamic";

// In-memory rate limiter: 60 req/min per IP, sliding 1-min window.
// Survives a single function instance lifecycle — not perfect, but enough
// for v1 to keep abuse manageable while we evaluate real demand.
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 60;
const rateBuckets = new Map<string, number[]>();

function checkRate(ip: string): { allowed: boolean; remaining: number; resetMs: number } {
  const now = Date.now();
  const bucket = (rateBuckets.get(ip) || []).filter(ts => now - ts < RATE_WINDOW_MS);
  if (bucket.length >= RATE_MAX) {
    return { allowed: false, remaining: 0, resetMs: RATE_WINDOW_MS - (now - bucket[0]) };
  }
  bucket.push(now);
  rateBuckets.set(ip, bucket);
  // Light GC — cap map size
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) {
      if (v.every(ts => now - ts >= RATE_WINDOW_MS)) rateBuckets.delete(k);
    }
  }
  return { allowed: true, remaining: RATE_MAX - bucket.length, resetMs: RATE_WINDOW_MS };
}

export async function GET(req: NextRequest) {
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown";
  const rate = checkRate(ip);

  if (!rate.allowed) {
    return NextResponse.json(
      { ok: false, error: "rate_limit_exceeded", retry_after_ms: rate.resetMs },
      {
        status: 429,
        headers: {
          "X-RateLimit-Limit": String(RATE_MAX),
          "X-RateLimit-Remaining": "0",
          "X-RateLimit-Reset": String(Math.ceil(rate.resetMs / 1000)),
          "Access-Control-Allow-Origin": "*"
        }
      }
    );
  }

  const sb = publicClient();
  if (!sb) {
    return NextResponse.json({ ok: false, error: "db_unavailable" }, { status: 503 });
  }

  const { searchParams } = new URL(req.url);
  const limit = Math.min(Math.max(parseInt(searchParams.get("limit") || "50"), 1), 200);
  const offset = Math.max(parseInt(searchParams.get("offset") || "0"), 0);
  const kind = searchParams.get("kind");
  const minScore = parseFloat(searchParams.get("min_score") || "0");
  const since = searchParams.get("since");
  const token = searchParams.get("token");

  let q = sb
    .from("signals")
    .select("id, token_symbol, token_name, token_address, kind, score, detected_at, buyer_count, combined_volume_usd, price_at_signal, price_now, pnl_pct, pnl_1h_pct, pnl_6h_pct, pnl_24h_pct, peak_pct, meta", { count: "exact" })
    .order("detected_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (kind && ["buy", "sell", "stealth", "graduation", "bleed"].includes(kind)) {
    q = q.eq("kind", kind);
  }
  if (minScore > 0) q = q.gte("score", minScore);
  if (since) {
    const isoSince = new Date(since).toISOString();
    if (!isNaN(new Date(isoSince).getTime())) q = q.gte("detected_at", isoSince);
  }
  if (token) q = q.eq("token_address", token);

  const { data, error, count } = await q;
  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  // Shape output: strip internal-only fields, expose only stable contract
  const signals = (data || []).map((s: any) => ({
    id: s.id,
    token: {
      symbol: s.token_symbol,
      name: s.token_name,
      address: s.token_address
    },
    kind: s.kind,
    score: Math.round(s.score * 10) / 10,
    detected_at: s.detected_at,
    cluster: {
      buyer_count: s.buyer_count,
      combined_volume_usd: s.combined_volume_usd ? Math.round(s.combined_volume_usd * 100) / 100 : null
    },
    price: {
      at_signal: s.price_at_signal,
      now: s.price_now
    },
    performance: {
      pnl_now_pct: s.pnl_pct,
      pnl_1h_pct: s.pnl_1h_pct,
      pnl_6h_pct: s.pnl_6h_pct,
      pnl_24h_pct: s.pnl_24h_pct,
      peak_pct: s.peak_pct
    },
    meta: {
      liquidity_usd: s.meta?.liquidity ?? null,
      market_cap_usd: s.meta?.marketCap ?? null,
      volume_24h_usd: s.meta?.v24hUSD ?? null,
      holder_count: s.meta?.holderCount ?? null,
      stealth_growth_pct: s.meta?.stealthGrowthPct ?? null
    },
    url: `https://smart-money-sol.vercel.app/signal/${s.id}`
  }));

  return NextResponse.json(
    {
      ok: true,
      data: signals,
      pagination: {
        limit,
        offset,
        total: count ?? null,
        has_more: count != null ? offset + limit < count : signals.length === limit
      },
      ratelimit: {
        limit: RATE_MAX,
        remaining: rate.remaining,
        window_seconds: RATE_WINDOW_MS / 1000
      }
    },
    {
      headers: {
        "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60",
        "X-RateLimit-Limit": String(RATE_MAX),
        "X-RateLimit-Remaining": String(rate.remaining),
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET",
        "Access-Control-Allow-Headers": "Content-Type"
      }
    }
  );
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    }
  });
}
