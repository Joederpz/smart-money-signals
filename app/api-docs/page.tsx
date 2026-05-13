/**
 * /api-docs — public API documentation.
 * All endpoints listed here are publicly accessible without auth (read-only).
 */
import Link from "next/link";

export const metadata = {
  title: "API · Smart Money Signals",
  description: "Free public API. Pull live Solana smart-money signals into your bot, dashboard, or app."
};

export const revalidate = 60;

async function getLiveStatsPreview(): Promise<any | null> {
  try {
    const r = await fetch("https://smart-money-sol.vercel.app/api/signals/stats", { next: { revalidate: 60 } });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function getLiveSignalsPreview(): Promise<any | null> {
  try {
    const r = await fetch("https://smart-money-sol.vercel.app/api/signals?limit=2", { next: { revalidate: 60 } });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

const ENDPOINTS = [
  {
    method: "GET",
    path: "/api/v1/signals",
    desc: "🆕 Sprint 4 — Stable v1 public endpoint. Paginated signal feed with clean schema. 60 req/min per-IP rate limit, edge-cached. Use this for production integrations.",
    params: [
      { name: "limit", desc: "Page size 1–200 (default 50)" },
      { name: "offset", desc: "Pagination offset (default 0)" },
      { name: "kind", desc: "buy | sell | stealth | graduation | bleed" },
      { name: "min_score", desc: "Minimum score filter" },
      { name: "since", desc: "ISO8601 — only signals after this timestamp" },
      { name: "token", desc: "Filter by specific token address" }
    ],
    example: "https://smart-money-sol.vercel.app/api/v1/signals?limit=10&kind=stealth&min_score=70"
  },
  {
    method: "GET",
    path: "/api/v1/stats",
    desc: "🆕 Sprint 4 — Aggregate performance over N days. Hit rate, avg/median peak, top 10 calls.",
    params: [{ name: "days", desc: "Lookback (1–90, default 7)" }],
    example: "https://smart-money-sol.vercel.app/api/v1/stats?days=7"
  },
  {
    method: "GET",
    path: "/api/v1/backtest",
    desc: "🆕 Sprint 4 — Equal-weight portfolio replay. Pick a strategy, lookback window, score floor, and stake size; we return hit rate, peak/median/p95 returns, distribution buckets, by-kind cohort, and the top + worst 5 calls.",
    params: [
      { name: "strategy", desc: "all | cluster | elite | stealth | graduation | bleed (default all)" },
      { name: "days", desc: "Lookback window 1–90 (default 30)" },
      { name: "min_score", desc: "Score floor 0–100 (default 0)" },
      { name: "stake_usd", desc: "Per-signal stake for the simulation (default 100)" }
    ],
    example: "https://smart-money-sol.vercel.app/api/v1/backtest?strategy=stealth&days=30&stake_usd=100"
  },
  {
    method: "GET",
    path: "/api/signals",
    desc: "Legacy: List recent signals. Returns up to 50. Prefer /api/v1/signals for new integrations.",
    params: [{ name: "limit", desc: "Max signals to return (default 20, max 50)" }],
    example: "https://smart-money-sol.vercel.app/api/signals?limit=10"
  },
  {
    method: "GET",
    path: "/api/signals/stats",
    desc: "Aggregate stats: peak hit rate, avg peak return, take-profit threshold table, best call, score-tier breakdown.",
    params: [
      { name: "days", desc: "Lookback window (default 30, max 90)" },
      { name: "minScore", desc: "Score floor (default 30; pass 0 for all signals)" }
    ],
    example: "https://smart-money-sol.vercel.app/api/signals/stats?days=7&minScore=30"
  },
  {
    method: "GET",
    path: "/api/signals/[id]/performance",
    desc: "Full performance receipts for a signal (1h, 6h, 24h, live).",
    params: [],
    example: "https://smart-money-sol.vercel.app/api/signals/58/performance"
  },
  {
    method: "GET",
    path: "/api/signals/stream",
    desc: "Server-sent events stream of new signals as they fire.",
    params: [],
    example: "EventSource('https://smart-money-sol.vercel.app/api/signals/stream')"
  },
  {
    method: "GET",
    path: "/api/wallets",
    desc: "Top tracked wallets ranked by 30d PnL.",
    params: [],
    example: "https://smart-money-sol.vercel.app/api/wallets"
  },
  {
    method: "GET",
    path: "/api/wallets/top-traders",
    desc: "Birdeye gainers leaderboard, enriched with our tracking data.",
    params: [
      { name: "type", desc: "today | yesterday | 1W | 1M (default today)" },
      { name: "limit", desc: "1–10 (Birdeye free tier cap)" }
    ],
    example: "https://smart-money-sol.vercel.app/api/wallets/top-traders?type=1W&limit=10"
  },
  {
    method: "GET",
    path: "/api/tokens/new",
    desc: "Trending Solana tokens cross-referenced with smart-money signals.",
    params: [{ name: "limit", desc: "Max tokens (default 20, max 50)" }],
    example: "https://smart-money-sol.vercel.app/api/tokens/new?limit=10"
  },
  {
    method: "GET",
    path: "/api/health",
    desc: "Pipeline status. Use for uptime monitors.",
    params: [],
    example: "https://smart-money-sol.vercel.app/api/health"
  },
  {
    method: "GET",
    path: "/api/activity",
    desc: "Recent trade activity from tracked wallets.",
    params: [],
    example: "https://smart-money-sol.vercel.app/api/activity"
  }
];

export default async function ApiDocsPage() {
  const [livestats, livesignals] = await Promise.all([getLiveStatsPreview(), getLiveSignalsPreview()]);

  return (
    <div className="space-y-6">
      <div className="glass glow rounded-2xl p-8">
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-border bg-panel/50 px-3 py-1 text-xs">
          <span className="font-medium text-green">● FREE</span>
          <span className="text-muted">No auth · No rate limit · Public data</span>
        </div>
        <h1 className="text-3xl font-bold tracking-tight md:text-4xl">
          Smart Money Signals{" "}
          <span className="bg-gradient-to-r from-accent to-accent2 bg-clip-text text-transparent">API</span>
        </h1>
        <p className="mt-3 max-w-2xl text-muted">
          Pull live signals into your trading bot, Discord, dashboard, or research notebook.
          All endpoints return JSON. No API key required for read access.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <a
            href="https://smart-money-sol.vercel.app/api/signals?limit=3"
            target="_blank"
            className="rounded-md bg-accent px-4 py-2 text-sm font-bold text-bg hover:opacity-90"
          >
            Try it now →
          </a>
          <Link
            href="/sdk"
            className="rounded-md border border-purple-400/40 bg-purple-500/10 px-4 py-2 text-sm font-medium text-purple-200 hover:bg-purple-500/20"
          >
            TypeScript SDK ↗
          </Link>
          <Link
            href="/widget"
            className="rounded-md border border-border bg-panel/80 px-4 py-2 text-sm font-medium hover:border-accent"
          >
            Embed widget
          </Link>
          <Link
            href="/status"
            className="rounded-md border border-border bg-panel/80 px-4 py-2 text-sm font-medium hover:border-accent"
          >
            Status
          </Link>
        </div>
      </div>

      {/* SDK callout — high-value visual nudge to install the npm package */}
      <div className="rounded-2xl border border-purple-400/30 bg-gradient-to-br from-purple-500/10 to-bg p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-[10px] font-bold uppercase tracking-widest text-purple-300">
              🆕 Sprint 4 · official TypeScript SDK
            </div>
            <div className="mt-1 text-lg font-semibold">@smartmoney/sdk</div>
            <div className="text-xs text-muted">
              Zero deps · works in Node, browsers, Deno, edge runtimes. Full types match the v1 contract.
            </div>
          </div>
          <div className="flex items-center gap-3">
            <code className="rounded-md border border-purple-400/30 bg-bg/60 px-3 py-1.5 font-mono text-xs text-purple-200">
              npm i @smartmoney/sdk
            </code>
            <Link
              href="/sdk"
              className="rounded-md bg-purple-500 px-3 py-1.5 text-xs font-bold text-white hover:opacity-90"
            >
              Docs →
            </Link>
          </div>
        </div>
      </div>

      {/* Attribution + data-source disclosure. Required if you redistribute
          any of our response payload anywhere downstream. */}
      <div className="rounded-2xl border border-cyan-400/30 bg-cyan-400/5 p-6">
        <div className="text-[10px] font-bold uppercase tracking-widest text-cyan-300">
          ✱ Attribution — please read before integrating
        </div>
        <h2 className="mt-2 text-lg font-semibold">Built on Birdeye Data API</h2>
        <div className="mt-2 space-y-2 text-sm text-muted">
          <p>
            Smart Money Signals is built on <a className="text-cyan-300 hover:underline" href="https://bds.birdeye.so" target="_blank" rel="noopener">Birdeye Data API</a>.
            Token metadata fields in our response (<code className="rounded bg-panel/60 px-1 text-cyan-200">meta.liquidity_usd</code>,{" "}
            <code className="rounded bg-panel/60 px-1 text-cyan-200">meta.market_cap_usd</code>,{" "}
            <code className="rounded bg-panel/60 px-1 text-cyan-200">meta.volume_24h_usd</code>,{" "}
            <code className="rounded bg-panel/60 px-1 text-cyan-200">meta.holder_count</code>) are point-in-time
            snapshots sourced from Birdeye at signal-fire. All other fields (scores, cluster detection, stealth
            patterns, performance tracking) are Smart Money Signals' own derived analytics.
          </p>
          <p>
            <strong className="text-text">If you build anything on top of this API</strong> — bot, dashboard, embed,
            third-party SDK, research tool — please display attribution prominently in your UI:
          </p>
          <pre className="overflow-x-auto rounded-md bg-bg/60 p-3 text-[12px] text-cyan-200">
{`Powered by Smart Money Signals · Built on Birdeye Data API`}
          </pre>
          <p>
            And link back to <code className="rounded bg-panel/60 px-1">https://bds.birdeye.so</code> wherever
            you display Birdeye-sourced fields. This is required if you redistribute any portion of our payload
            and ensures we stay aligned with Birdeye's <a className="text-cyan-300 hover:underline" href="https://docs.birdeye.so/docs/terms" target="_blank" rel="noopener">Terms of Service</a> together.
          </p>
        </div>
      </div>

      {/* Quick start */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-3 text-lg font-semibold">Quick start</h2>
        <p className="mb-3 text-sm text-muted">Curl example — pull the latest 5 signals:</p>
        <pre className="overflow-x-auto rounded-lg bg-panel2 p-4 text-[12px] leading-relaxed">
          <code className="text-accent2">curl</code>{" "}
          <span className="text-muted">https://smart-money-sol.vercel.app/api/signals?limit=5</span>
        </pre>

        <p className="mt-4 mb-3 text-sm text-muted">Python:</p>
        <pre className="overflow-x-auto rounded-lg bg-panel2 p-4 text-[12px] leading-relaxed">
          <code className="text-muted">{`import requests

r = requests.get("https://smart-money-sol.vercel.app/api/signals", params={"limit": 5})
for sig in r.json()["signals"]:
    print(f"\${sig['token_symbol']} score={sig['score']:.0f} pnl={sig['pnl_pct']:.1f}%")`}</code>
        </pre>

        <p className="mt-4 mb-3 text-sm text-muted">Node.js (live stream):</p>
        <pre className="overflow-x-auto rounded-lg bg-panel2 p-4 text-[12px] leading-relaxed">
          <code className="text-muted">{`import EventSource from "eventsource";

const es = new EventSource("https://smart-money-sol.vercel.app/api/signals/stream");
es.onmessage = (ev) => {
  const sig = JSON.parse(ev.data);
  console.log("NEW:", sig.token_symbol, "score", sig.score);
};`}</code>
        </pre>
      </div>

      {/* Live preview — actual JSON response from the API right now */}
      <div className="glass rounded-2xl p-6">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold">📡 Live response preview</h2>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-green/30 bg-green/10 px-2 py-0.5 text-[10px] font-mono text-green">
            <span className="relative flex h-1.5 w-1.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green opacity-75"></span>
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-green"></span>
            </span>
            LIVE · refreshes every 60s
          </span>
        </div>
        <p className="mb-4 text-xs text-muted">
          This is the actual JSON our API returns right now — fetched server-side and rendered fresh on every request.
        </p>

        <div className="grid gap-4 lg:grid-cols-2">
          {/* /api/signals/stats */}
          <div className="rounded-lg border border-border bg-panel2 p-4">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <code className="break-all text-xs text-accent2">GET /api/signals/stats</code>
              <a
                href="https://smart-money-sol.vercel.app/api/signals/stats"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[10px] text-muted hover:text-accent2 hover:underline"
              >
                open ↗
              </a>
            </div>
            <pre className="overflow-auto rounded bg-bg p-3 text-[10px] leading-relaxed text-muted max-h-80">
              <code>{livestats ? JSON.stringify(livestats, null, 2) : "// API unreachable"}</code>
            </pre>
          </div>

          {/* /api/signals */}
          <div className="rounded-lg border border-border bg-panel2 p-4">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <code className="break-all text-xs text-accent2">GET /api/signals?limit=2</code>
              <a
                href="https://smart-money-sol.vercel.app/api/signals?limit=2"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[10px] text-muted hover:text-accent2 hover:underline"
              >
                open ↗
              </a>
            </div>
            <pre className="overflow-auto rounded bg-bg p-3 text-[10px] leading-relaxed text-muted max-h-80">
              <code>{livesignals ? JSON.stringify(livesignals, null, 2) : "// API unreachable"}</code>
            </pre>
          </div>
        </div>
      </div>

      {/* Endpoint reference */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-4 text-lg font-semibold">Endpoint reference</h2>
        <div className="space-y-4">
          {ENDPOINTS.map((ep) => (
            <div key={ep.path} className="rounded-lg border border-border bg-panel2 p-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="rounded bg-green/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-green">
                  {ep.method}
                </span>
                <code className="font-mono text-sm font-semibold">{ep.path}</code>
              </div>
              <div className="mt-1 text-sm text-muted">{ep.desc}</div>
              {ep.params.length > 0 && (
                <div className="mt-2 text-xs">
                  <div className="mb-0.5 text-[10px] uppercase tracking-wider text-muted">Params</div>
                  <ul className="space-y-0.5 pl-3">
                    {ep.params.map((p) => (
                      <li key={p.name}>
                        <code className="text-accent2">{p.name}</code>
                        <span className="text-muted"> — {p.desc}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="mt-2 text-xs">
                <a
                  href={ep.example.startsWith("http") ? ep.example : "#"}
                  target="_blank"
                  className="break-all font-mono text-accent2 hover:underline"
                >
                  {ep.example}
                </a>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Schema */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-3 text-lg font-semibold">Signal schema</h2>
        <pre className="overflow-x-auto rounded-lg bg-panel2 p-4 text-[11px] leading-relaxed text-muted">
          <code>{`{
  id: number,
  token_address: string,        // Solana mint address
  token_symbol: string,
  token_name: string,
  detected_at: string,          // ISO timestamp
  score: number,                // 0–100, see scoring formula below
  kind: "buy" | "sell",
  buyers: string[],             // wallet addresses
  buyer_count: number,
  combined_volume_usd: number,
  price_at_signal: number,
  price_now: number,
  pnl_pct: number,              // live PnL since signal fired
  pnl_1h_pct: number | null,    // captured at +1h
  pnl_6h_pct: number | null,    // captured at +6h
  pnl_24h_pct: number | null,   // captured at +24h
  meta: {
    liquidity: number,
    marketCap: number,
    v24hUSD: number,
    priceChange24h: number,
    topHolderPct: number,
    buyerRanks: number[]        // rank of each buying wallet
  }
}`}</code>
        </pre>
      </div>

      {/* Scoring */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-3 text-lg font-semibold">Scoring formula</h2>
        <p className="mb-3 text-sm text-muted">
          Score is a 0–100 composite. Higher = stronger signal.
        </p>
        <pre className="overflow-x-auto rounded-lg bg-panel2 p-4 text-[12px] leading-relaxed">
          <code className="text-muted">{`buyer_weight   = sum( 1 / sqrt(rank) )      // unique buyers, weighted by quality
volume_weight  = log10(1 + combined_usd) / 5
recency_weight = 1 / (1 + minutes_since_first_buy / 30)
score = clamp( 25 * buyer_weight + 25 * volume_weight + 50 * recency_weight, 0, 100 )`}</code>
        </pre>
      </div>

      <div className="glass rounded-2xl border-accent/30 bg-accent/5 p-6 text-sm">
        <h3 className="mb-2 font-semibold text-accent">Building something cool with this?</h3>
        <p className="text-muted">
          Tag <a href="https://t.me/Smart_MoneySol" className="text-accent2 hover:underline">@Smart_MoneySol</a>{" "}
          on Telegram or post on X — we&apos;ll boost it. PRs welcome on the open-source version.
        </p>
      </div>
    </div>
  );
}
