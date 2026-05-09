/**
 * Trending × Smart Money crossover.
 * Pulls Birdeye's top trending tokens, then cross-references with our
 * signals + recent trades to surface "trending AND smart money touched" tokens.
 * Falls back to recent signals when Birdeye is unavailable.
 */
import { trendingTokens } from "@/lib/birdeye";
import { publicClient } from "@/lib/db";
import Link from "next/link";

export const metadata = {
  title: "Trending × Smart Money · Smart Money Signals",
  description: "Birdeye trending tokens cross-referenced with smart-money wallet activity. Find tokens trending AND being accumulated by top traders.",
  openGraph: {
    title: "Trending × Smart Money · Smart Money Signals",
    description: "Trending tokens that smart money also bought.",
    images: ["/api/og/home"]
  },
  twitter: { card: "summary_large_image" as const }
};

export const revalidate = 60;

async function getTrendingTokens(sb: ReturnType<typeof publicClient>): Promise<{ tokens: any[]; fromCache: boolean }> {
  // 1. Try Supabase cache first (fast, no rate limit)
  if (sb) {
    const { data: cached } = await sb
      .from("api_cache")
      .select("value, updated_at")
      .eq("key", "trending_tokens")
      .single();

    if (cached?.value) {
      const ageMs = Date.now() - new Date(cached.updated_at).getTime();
      if (ageMs < 20 * 60 * 1000) { // fresh if < 20 min old
        const tokens = (cached.value as any).tokens ?? [];
        return { tokens, fromCache: true };
      }
    }
  }

  // 2. Fall back to live Birdeye call
  try {
    const raw = await trendingTokens(20, 0);
    const tokens: any[] = (raw as any).items ?? (raw as any).tokens ?? [];
    return { tokens, fromCache: false };
  } catch {
    return { tokens: [], fromCache: false };
  }
}

async function load() {
  const sb = publicClient();
  const { tokens, fromCache } = await getTrendingTokens(sb);

  const birdeyeDown = tokens.length === 0;

  if (!sb) return { withSignal: [], withoutSignal: [], birdeyeDown, fromCache };

  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  // Always load recent signals from DB
  const { data: recentSignals } = await sb
    .from("signals")
    .select("token_address, token_symbol, token_name, id, score, buyer_count, detected_at, price_at_signal, meta")
    .order("detected_at", { ascending: false })
    .limit(50);

  const signalMap = new Map<string, any>();
  for (const s of recentSignals || []) {
    if (!signalMap.has(s.token_address)) signalMap.set(s.token_address, s);
  }

  // When Birdeye is down, show recent signal tokens as fallback
  if (birdeyeDown) {
    const sigTokens = (recentSignals || []).map((s: any) => ({
      address: s.token_address,
      symbol: s.token_symbol,
      name: s.token_name,
      price: s.price_at_signal,
      priceChange24hPercent: s.meta?.priceChange24h ?? null,
      liquidity: s.meta?.liquidity ?? null,
      v24hUSD: s.meta?.v24hUSD ?? null,
      rank: null,
      signal: s,
      smartMoneyBuys: null
    }));
    return { withSignal: sigTokens, withoutSignal: [], birdeyeDown };
  }

  // Normal path: Birdeye trending available
  const addresses = tokens.map((t: any) => t.address);

  const { data: trades } = await sb
    .from("trades")
    .select("token_address, wallet, volume_usd, wallets!inner(rank)")
    .in("token_address", addresses)
    .gte("block_time", since24h)
    .eq("side", "buy");

  const tradeMap = new Map<string, { wallets: number; volume: number }>();
  for (const t of trades || []) {
    const cur = tradeMap.get((t as any).token_address) || { wallets: 0, volume: 0 };
    cur.wallets += 1;
    cur.volume += (t as any).volume_usd || 0;
    tradeMap.set((t as any).token_address, cur);
  }

  const enriched = tokens.map((t: any) => ({
    ...t,
    signal: signalMap.get(t.address) ?? null,
    smartMoneyBuys: tradeMap.get(t.address) ?? null
  }));

  enriched.sort((a: any, b: any) => {
    const aScore = (a.signal ? 2 : 0) + (a.smartMoneyBuys ? 1 : 0);
    const bScore = (b.signal ? 2 : 0) + (b.smartMoneyBuys ? 1 : 0);
    if (bScore !== aScore) return bScore - aScore;
    return (a.rank ?? 99) - (b.rank ?? 99);
  });

  const withSignal = enriched.filter((t: any) => t.signal || t.smartMoneyBuys);
  const withoutSignal = enriched.filter((t: any) => !t.signal && !t.smartMoneyBuys);

  return { withSignal, withoutSignal, birdeyeDown, fromCache };
}

export default async function TrendingPage() {
  const { withSignal = [], withoutSignal = [], birdeyeDown = false, fromCache = false } = await load();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Trending × Smart Money</h1>
        <p className="mt-1 text-sm text-muted">
          {birdeyeDown
            ? "Showing recent smart money signals — Birdeye trending data temporarily unavailable."
            : "Birdeye's top 50 trending tokens cross-referenced with our tracked wallet activity. Tokens flagged below have been touched by smart money in the last 24h."}
        </p>
        {birdeyeDown && (
          <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-yellow-500/30 bg-yellow-500/10 px-3 py-1 text-xs text-yellow-400">
            <span className="h-1.5 w-1.5 rounded-full bg-yellow-400" />
            Birdeye trending unavailable · showing signal history
          </div>
        )}
      </div>

      {withSignal.length > 0 && (
        <section>
          <div className="mb-3 flex items-center gap-2">
            <span className="rounded-full bg-accent/20 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-accent">
              {birdeyeDown ? "Recent Signals" : "Smart Money Active"}
            </span>
            <span className="text-xs text-muted">{withSignal.length} tokens</span>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {withSignal.map((t: any) => (
              <TrendCard key={t.address} t={t} highlighted />
            ))}
          </div>
        </section>
      )}

      {withoutSignal.length > 0 && (
        <section>
          <div className="mb-3 flex items-center gap-2">
            <span className="text-xs font-medium text-muted uppercase tracking-wider">Trending only</span>
            <span className="text-xs text-muted">{withoutSignal.length} tokens — no tracked wallet activity</span>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {withoutSignal.map((t: any) => (
              <TrendCard key={t.address} t={t} />
            ))}
          </div>
        </section>
      )}

      {withSignal.length === 0 && withoutSignal.length === 0 && (
        <div className="glass rounded-xl p-10 text-center text-muted">
          No data available right now — check back shortly.
        </div>
      )}
    </div>
  );
}

function fmt$(n: number | null | undefined) {
  if (!n) return "—";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}k`;
  return `$${n.toFixed(0)}`;
}

function TrendCard({ t, highlighted }: { t: any; highlighted?: boolean }) {
  const change = t.priceChange24hPercent ?? t.price_change_24h_percent;
  const liq = t.liquidity ?? t.realLiquidity;
  const vol = t.v24hUSD ?? t.volume24hUSD ?? t.volume24h;

  return (
    <div className={`glass relative rounded-2xl p-4 transition hover:border-accent/50 hover:bg-panel ${highlighted ? "border-accent/30" : ""}`}>
      {highlighted && (
        <div className="absolute inset-x-0 top-0 h-px" style={{ background: "linear-gradient(90deg,transparent,#7c5cff,transparent)" }} />
      )}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Link href={`/token/${t.address}`} className="text-base font-bold hover:text-accent">
              ${t.symbol}
            </Link>
            {t.rank && (
              <span className="text-[10px] text-muted">#{t.rank}</span>
            )}
          </div>
          {t.name && <div className="truncate text-xs text-muted">{t.name}</div>}
        </div>
        <div className="text-right shrink-0">
          {t.price != null && (
            <div className="font-mono text-sm font-semibold">${t.price < 0.001 ? t.price.toExponential(2) : t.price.toPrecision(4)}</div>
          )}
          {change != null && (
            <div className={`text-xs font-mono ${change >= 0 ? "text-green" : "text-red"}`}>
              {change >= 0 ? "+" : ""}{change.toFixed(1)}%
            </div>
          )}
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
        <div>
          <div className="text-[9px] uppercase tracking-wider text-muted">Liquidity</div>
          <div className="font-mono font-medium">{fmt$(liq)}</div>
        </div>
        <div>
          <div className="text-[9px] uppercase tracking-wider text-muted">24h Vol</div>
          <div className="font-mono font-medium">{fmt$(vol)}</div>
        </div>
      </div>

      {t.signal && (
        <Link
          href={`/signal/${t.signal.id}`}
          className="mt-3 flex items-center gap-2 rounded-lg border border-accent/30 bg-accent/5 px-3 py-1.5 text-xs hover:bg-accent/10"
        >
          <span className="font-bold text-accent">Signal</span>
          <span className="text-muted">score {Math.round(t.signal.score)} · {t.signal.buyer_count} wallets</span>
        </Link>
      )}
      {!t.signal && t.smartMoneyBuys && (
        <div className="mt-3 flex items-center gap-2 rounded-lg border border-accent2/20 bg-accent2/5 px-3 py-1.5 text-xs">
          <span className="font-bold text-accent2">SM activity</span>
          <span className="text-muted">{t.smartMoneyBuys.wallets} buys · {fmt$(t.smartMoneyBuys.volume)}</span>
        </div>
      )}
    </div>
  );
}
