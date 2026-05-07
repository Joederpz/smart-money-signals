/**
 * /api-docs — public API documentation.
 * All endpoints listed here are publicly accessible without auth (read-only).
 */
import Link from "next/link";

export const metadata = {
  title: "API · Smart Money Signals",
  description: "Free public API. Pull live Solana smart-money signals into your bot, dashboard, or app."
};

const ENDPOINTS = [
  {
    method: "GET",
    path: "/api/signals",
    desc: "List recent signals. Returns up to 50.",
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

export default function ApiDocsPage() {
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
            href="/widget"
            className="rounded-md border border-border bg-panel/80 px-4 py-2 text-sm font-medium hover:border-accent"
          >
            Embed widget
          </Link>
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
