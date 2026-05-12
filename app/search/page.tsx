/**
 * Token Search — smart money history + safety score + AI analysis.
 * All async work is done in searchToken(). Components are synchronous.
 */
import { publicClient } from "@/lib/db";
import { safeTokenOverview, tokenHolders, tokenSecurity, TokenSecurity } from "@/lib/birdeye";
import { assessRisk } from "@/lib/risk";
import Anthropic from "@anthropic-ai/sdk";
import Link from "next/link";

export const dynamic = "force-dynamic";

// ─── types ────────────────────────────────────────────────────────────────────

type SearchData = {
  meta: Awaited<ReturnType<typeof safeTokenOverview>>;
  signals: any[];
  buys: any[];
  security: TokenSecurity | null;
  topHolderPct: number | null;
  aiAnalysis: string;
  adjustedRiskScore: number;
  adjustedTier: "safe" | "caution" | "risky" | "rug";
  riskReasons: string[];
};

// ─── AI helpers ───────────────────────────────────────────────────────────────

async function getAiAnalysis(params: {
  symbol: string;
  signalCount: number;
  uniqueBuyers: number;
  totalVol: number;
  liquidity?: number | null;
  marketCap?: number | null;
  v24hUSD?: number | null;
  topHolderPct?: number | null;
  riskTier: string;
  riskScore: number;
  mintAuthActive: boolean;
  freezeAuthActive: boolean;
}): Promise<string> {
  const prompt = `You are a sharp on-chain crypto analyst. A user searched for $${params.symbol} on a smart-money tracker.

IMPORTANT: There are TWO separate things to assess — (1) smart money interest (have elite tracked wallets bought this?) and (2) token structure safety (is it a rug risk?). Keep these clearly separate.

Data:
- Smart money signals fired: ${params.signalCount}
- Unique tracked-wallet buyers: ${params.uniqueBuyers}
- Total tracked buy volume: $${Math.round(params.totalVol).toLocaleString()}
- Token structure rug-risk tier: ${params.riskTier} (${params.riskScore === 0 ? "clean — no red flags" : `${params.riskScore}/100 risk score`})
- Liquidity: ${params.liquidity ? "$" + Math.round(params.liquidity).toLocaleString() : "unknown"}
- Market cap: ${params.marketCap ? "$" + Math.round(params.marketCap).toLocaleString() : "unknown"}
- 24h volume: ${params.v24hUSD ? "$" + Math.round(params.v24hUSD).toLocaleString() : "unknown"}
- Top-10 holder concentration: ${params.topHolderPct ? params.topHolderPct.toFixed(0) + "%" : "unknown"}
- Mint authority active: ${params.mintAuthActive ? "YES (dangerous — team can print supply)" : "no"}
- Freeze authority active: ${params.freezeAuthActive ? "YES (dangerous — team can freeze wallets)" : "no"}

Write exactly 2 sentences:
1. Smart money verdict: what the tracked-wallet data says (mention the numbers). If 0 buyers, say so plainly.
2. Structure verdict: whether the token is clean or risky from a rug-risk perspective (mention rug-risk tier and any flags).
Do NOT conflate the two. A token can be structurally safe but have zero smart money interest. Be direct, use numbers, no hedging, no emoji.`;

  try {
    if (process.env.ANTHROPIC_API_KEY) {
      const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
      const msg = await client.messages.create({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 200,
        messages: [{ role: "user", content: prompt }]
      });
      const block = msg.content[0];
      if (block.type === "text" && block.text.trim()) return block.text.trim();
    }
  } catch {}

  try {
    if (process.env.GROQ_API_KEY) {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${process.env.GROQ_API_KEY}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: "llama-3.3-70b-versatile",
          max_tokens: 200,
          temperature: 0.3,
          messages: [{ role: "user", content: prompt }]
        })
      });
      if (res.ok) {
        const j = await res.json() as { choices: Array<{ message: { content: string } }> };
        const text = j.choices?.[0]?.message?.content?.trim();
        if (text) return text;
      }
    }
  } catch {}

  // Rule-based fallback
  if (params.signalCount === 0 && params.uniqueBuyers === 0) {
    return `No tracked smart-money wallets have bought $${params.symbol}, so there is no on-chain conviction from elite traders. ${params.riskTier === "rug" ? "The risk profile is concerning — avoid until fundamentals improve." : "Watch for fresh wallet activity before considering a position."}`;
  }
  const conviction = params.signalCount >= 3 ? "strong" : params.signalCount >= 1 ? "notable" : "light";
  return `${params.uniqueBuyers} tracked wallet${params.uniqueBuyers === 1 ? "" : "s"} accumulated $${Math.round(params.totalVol / 1000)}k in $${params.symbol} — ${conviction} smart-money conviction. ${params.riskTier === "safe" ? "The token structure looks clean enough to trade." : params.riskTier === "rug" ? "High concentration and thin liquidity make this a rug-tier risk." : "Treat as speculative and size conservatively."}`;
}

// ─── data loading ─────────────────────────────────────────────────────────────

async function searchToken(q: string): Promise<SearchData | null> {
  const sb = publicClient();
  if (!sb) return null;

  const isAddress = q.length >= 32;

  // Fetch everything in parallel, never let a single failure block the rest
  const [metaResult, holdersResult, secResult, signalsResult, buysResult] = await Promise.allSettled([
    isAddress ? safeTokenOverview(q) : Promise.resolve(null),
    isAddress ? tokenHolders(q, 10) : Promise.resolve(null),
    isAddress ? tokenSecurity(q) : Promise.resolve(null),
    sb.from("signals")
      .select("*")
      .or(isAddress ? `token_address.eq.${q}` : `token_symbol.ilike.%${q}%`)
      .order("detected_at", { ascending: false })
      .limit(20),
    sb.from("trades")
      .select("wallet, side, token_address, token_symbol, volume_usd, block_time, wallets!inner(label, rank)")
      .or(isAddress ? `token_address.eq.${q}` : `token_symbol.ilike.%${q}%`)
      .order("block_time", { ascending: false })
      .limit(30)
  ]);

  const meta = metaResult.status === "fulfilled" ? metaResult.value : null;
  const holders = holdersResult.status === "fulfilled" ? holdersResult.value : null;
  const security = secResult.status === "fulfilled" ? (secResult.value as TokenSecurity | null) : null;
  const signals: any[] = signalsResult.status === "fulfilled" ? (signalsResult.value as any).data || [] : [];
  const buys: any[] = buysResult.status === "fulfilled" ? (buysResult.value as any).data || [] : [];

  // Top-10 holder %: prefer security endpoint, fall back to holders list
  let topHolderPct: number | null = security?.top10HolderPercent
    ? security.top10HolderPercent * 100
    : null;
  if (!topHolderPct && holders) {
    const items = (holders as any).items || [];
    const top = items.slice(0, 10).reduce((s: number, x: any) => s + (x.uiAmount || 0), 0);
    const total = items.reduce((s: number, x: any) => s + (x.uiAmount || 0), 0);
    topHolderPct = total > 0 ? (top / total) * 100 : null;
  }

  // Risk score
  const risk = assessRisk({ liquidity: meta?.liquidity, topHolderPct, v24hUSD: meta?.v24hUSD });

  const mintAuthActive = !!(security?.mintAuthority);
  const freezeAuthActive = !!(security?.freezeAuthority);

  const securityFlags: string[] = [];
  if (mintAuthActive) securityFlags.push("Mint authority active");
  if (freezeAuthActive) securityFlags.push("Freeze authority active");
  if (security?.mutableMetadata) securityFlags.push("Mutable metadata");
  const transferFee = security?.transferFeeData?.newerTransferFee?.transferFeeBasisPoints ?? 0;
  if (transferFee > 0) securityFlags.push(`Transfer fee ${(transferFee / 100).toFixed(1)}%`);

  let adjustedRiskScore = risk.score;
  if (mintAuthActive) adjustedRiskScore = Math.min(100, adjustedRiskScore + 25);
  if (freezeAuthActive) adjustedRiskScore = Math.min(100, adjustedRiskScore + 20);

  const adjustedTier: "safe" | "caution" | "risky" | "rug" =
    adjustedRiskScore <= 25 ? "safe" :
    adjustedRiskScore <= 50 ? "caution" :
    adjustedRiskScore <= 75 ? "risky" : "rug";

  const riskReasons = [...risk.reasons, ...securityFlags];

  // Smart money summary
  const uniqueBuyers = new Set(buys.filter((b: any) => b.side === "buy").map((b: any) => b.wallet)).size;
  const totalVol = buys.reduce((s: number, b: any) => s + (b.volume_usd || 0), 0);

  // AI analysis — 4s timeout, always resolve
  const aiAnalysis = await Promise.race([
    getAiAnalysis({
      symbol: meta?.symbol || q,
      signalCount: signals.length,
      uniqueBuyers,
      totalVol,
      liquidity: meta?.liquidity,
      marketCap: meta?.marketCap,
      v24hUSD: meta?.v24hUSD,
      topHolderPct,
      riskTier: adjustedTier,
      riskScore: adjustedRiskScore,
      mintAuthActive,
      freezeAuthActive
    }),
    new Promise<string>(resolve =>
      setTimeout(() => resolve(
        `No AI key configured — showing rule-based analysis for $${meta?.symbol || q}. Risk tier: ${adjustedTier}.`
      ), 4000)
    )
  ]);

  return { meta, signals, buys, security, topHolderPct, aiAnalysis, adjustedRiskScore, adjustedTier, riskReasons };
}

// ─── page ─────────────────────────────────────────────────────────────────────

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;

  return (
    <div className="space-y-6">
      <form className="glass flex items-center gap-2 rounded-xl p-2">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search by token symbol or address (e.g. BONK or ETH9...)"
          className="flex-1 bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted"
          autoComplete="off"
        />
        <button className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
          Search
        </button>
      </form>

      {!q ? (
        <div className="glass rounded-xl p-8 text-center text-muted">
          Type a token symbol or address to see if smart money has touched it.
        </div>
      ) : (
        <SearchResults q={q} />
      )}
    </div>
  );
}

// ─── results ──────────────────────────────────────────────────────────────────

async function SearchResults({ q }: { q: string }) {
  const data = await searchToken(q);

  if (!data || (!data.signals.length && !data.buys.length && !data.meta)) {
    // Pull live wallet count so the message stays accurate as the pool grows
    let walletCount = 0;
    try {
      const sb = publicClient();
      if (sb) {
        const { count } = await sb.from("wallets").select("address", { count: "exact", head: true });
        walletCount = count ?? 0;
      }
    } catch {}
    return (
      <div className="glass rounded-xl p-8 text-center">
        <p className="text-muted">No tracked-wallet activity for &quot;{q}&quot;.</p>
        <p className="mt-2 text-xs text-muted">
          We track {walletCount > 0 ? walletCount.toLocaleString() : "hundreds of"} top-PnL Solana wallets. If smart money hasn&apos;t bought this token, no record will exist here.
        </p>
      </div>
    );
  }

  const { meta, signals, buys, security, topHolderPct, aiAnalysis, adjustedRiskScore, adjustedTier, riskReasons } = data;

  const uniqueBuyers = new Set(buys.filter((b: any) => b.side === "buy").map((b: any) => b.wallet)).size;
  const totalVol = buys.reduce((s: number, b: any) => s + (b.volume_usd || 0), 0);

  return (
    <div className="space-y-4">

      {/* ── Token meta ── */}
      {meta && (
        <div className="glass rounded-2xl p-6">
          <div className="flex items-baseline gap-3">
            <h1 className="text-2xl font-bold">${meta.symbol}</h1>
            <span className="text-muted">{meta.name}</span>
          </div>
          <div className="mt-1 font-mono text-xs text-muted">{meta.address}</div>
          <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Price" value={meta.price ? `$${meta.price < 0.001 ? meta.price.toExponential(2) : meta.price.toPrecision(4)}` : "—"} />
            <Stat label="Liquidity" value={meta.liquidity ? `$${Math.round(meta.liquidity).toLocaleString()}` : "—"} />
            <Stat label="Mkt Cap" value={meta.marketCap ? `$${Math.round(meta.marketCap).toLocaleString()}` : "—"} />
            <Stat label="24h Vol" value={meta.v24hUSD ? `$${Math.round(meta.v24hUSD).toLocaleString()}` : "—"} />
          </div>
        </div>
      )}

      {/* ── Safety Score ── */}
      <SafetyPanel
        riskScore={adjustedRiskScore}
        tier={adjustedTier}
        reasons={riskReasons}
        topHolderPct={topHolderPct}
        creationTime={security?.creationTime ?? null}
      />

      {/* ── AI Analysis ── */}
      <AiPanel analysis={aiAnalysis} provider={
        process.env.XAI_API_KEY ? "Grok" :
        process.env.ANTHROPIC_API_KEY ? "Claude" :
        process.env.GROQ_API_KEY ? "Groq" :
        "Rule-based"
      } />

      {/* ── Smart money summary ── */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-3 text-lg font-semibold">Smart-money summary</h2>
        <div className="grid grid-cols-3 gap-3 text-sm">
          <Stat label="Signals fired" value={signals.length.toString()} />
          <Stat label="Unique buyers" value={uniqueBuyers.toString()} />
          <Stat label="Total volume" value={`$${Math.round(totalVol).toLocaleString()}`} />
        </div>
      </div>

      {/* ── Signals ── */}
      {signals.length > 0 && (
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Signals</h2>
          <ul className="space-y-2">
            {signals.map((s: any) => (
              <li key={s.id} className="flex items-center justify-between border-b border-border/50 pb-2 text-sm">
                <Link href={`/signal/${s.id}`} className="hover:text-accent">
                  <span className="font-mono font-bold">{Math.round(s.score)}</span>
                  <span className="ml-3 text-text">${s.token_symbol || "?"}</span>
                  <span className="ml-2 text-muted">{s.buyer_count} buyers</span>
                </Link>
                <span className="text-xs text-muted">{new Date(s.detected_at).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ── Recent trades ── */}
      {buys.length > 0 && (
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Recent trades</h2>
          <ul className="space-y-2 text-sm">
            {buys.slice(0, 20).map((b: any, i: number) => (
              <li key={i} className="flex items-center justify-between border-b border-border/50 pb-2">
                <div>
                  <span className={`font-mono text-xs ${b.side === "buy" ? "text-green" : "text-red"}`}>
                    {b.side.toUpperCase()}
                  </span>
                  <span className="ml-2 font-medium">${b.token_symbol || b.token_address?.slice(0, 6)}</span>
                  <Link href={`/wallet/${b.wallet}`} className="ml-3 text-xs text-muted hover:text-accent">
                    {b.wallets?.label || b.wallet.slice(0, 8)}
                  </Link>
                </div>
                <div className="text-right text-xs">
                  <div className="font-mono">${Math.round(b.volume_usd || 0).toLocaleString()}</div>
                  <div className="text-muted">{new Date(b.block_time).toLocaleTimeString()}</div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

    </div>
  );
}

// ─── Safety panel ─────────────────────────────────────────────────────────────

function SafetyPanel({
  riskScore, tier, reasons, topHolderPct, creationTime
}: {
  riskScore: number;
  tier: "safe" | "caution" | "risky" | "rug";
  reasons: string[];
  topHolderPct: number | null;
  creationTime: number | null;
}) {
  const barColor = tier === "safe" ? "#22c55e" : tier === "caution" ? "#f59e0b" : tier === "risky" ? "#f97316" : "#ef4444";
  const tierLabel = tier === "safe" ? "CLEAN" : tier === "caution" ? "CAUTION" : tier === "risky" ? "RISKY" : "🚩 RUG-TIER";
  const tierSubtext = tier === "safe" ? "low rug risk" : tier === "caution" ? "moderate risk" : tier === "risky" ? "high risk" : "extreme risk";
  const tierTextColor = tier === "safe" ? "text-green" : tier === "caution" ? "text-yellow-400" : tier === "risky" ? "text-orange-400" : "text-red";
  const tierBorderBg = tier === "safe" ? "border-green/20 bg-green/5" : tier === "caution" ? "border-yellow-500/20 bg-yellow-500/5" : tier === "risky" ? "border-orange-500/20 bg-orange-500/5" : "border-red/20 bg-red/5";

  return (
    <div className={`glass rounded-2xl border p-5 ${tierBorderBg}`}>
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          {/* Circle score — shows risk score, 0 = best */}
          <div
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-2 font-mono text-base font-bold"
            style={{ borderColor: barColor, color: barColor }}
          >
            {riskScore}
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-muted">Rug Risk Score <span className="normal-case">(0 = clean)</span></div>
            <div className={`text-sm font-bold ${tierTextColor}`}>{tierLabel} <span className="text-[10px] font-normal opacity-70">{tierSubtext}</span></div>
          </div>
        </div>
        <div className="text-right text-xs text-muted shrink-0">
          {topHolderPct != null && (
            <div>Top-10 holders: <span className="font-mono font-semibold text-text">{topHolderPct.toFixed(0)}%</span></div>
          )}
          {creationTime && (
            <div>Created: <span className="font-mono font-semibold text-text">{new Date(creationTime * 1000).toLocaleDateString()}</span></div>
          )}
        </div>
      </div>

      {/* Bar — fills right as risk increases */}
      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-border">
        <div className="h-full rounded-full transition-all" style={{ width: `${Math.max(4, riskScore)}%`, background: barColor }} />
      </div>

      {/* Reason chips */}
      {reasons.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {reasons.map((r, i) => {
            const isGood = r.includes("Deep") || r.includes("Decentralized");
            return (
              <span
                key={i}
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border ${isGood ? "border-green/30 bg-green/10 text-green" : "border-border bg-panel2 text-muted"}`}
              >
                {isGood ? "✓ " : ""}{r}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── AI panel ─────────────────────────────────────────────────────────────────

function AiPanel({ analysis, provider }: { analysis: string; provider: string }) {
  return (
    <div className="relative glass rounded-2xl border border-accent/20 p-5" style={{ background: "rgba(124,92,255,0.04)" }}>
      <div className="absolute inset-x-0 top-0 h-px rounded-t-2xl" style={{ background: "linear-gradient(90deg,transparent,#7c5cff55,transparent)" }} />
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent/20 text-sm text-accent">
          ✦
        </div>
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-accent">AI Analysis</span>
            <span className="text-[10px] text-muted">{provider}</span>
          </div>
          <p className="text-sm leading-relaxed">{analysis}</p>
        </div>
      </div>
    </div>
  );
}

// ─── Stat ─────────────────────────────────────────────────────────────────────

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-panel2 p-3">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className="mt-1 font-mono text-sm font-semibold">{value}</div>
    </div>
  );
}
