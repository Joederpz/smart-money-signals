import { publicClient } from "@/lib/db";
import { safeTokenOverview, ohlcv, tokenSecurity } from "@/lib/birdeye";
import { assessRisk, tierLabel, tierEmoji } from "@/lib/risk";
import { notFound } from "next/navigation";
import Link from "next/link";
import Anthropic from "@anthropic-ai/sdk";
import { PriceChart } from "@/components/PriceChart";
import { Rotation } from "@/components/Rotation";
import { TradeLinks, PrimaryBuyButton } from "@/components/TradeLinks";
import { CopyAddress } from "@/components/CopyAddress";

export const revalidate = 300;

export async function generateMetadata({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  const sb = publicClient();
  if (!sb) return {};
  const { data: signal } = await sb
    .from("signals")
    .select("id, token_symbol, buyer_count, score")
    .eq("token_address", address)
    .order("detected_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!signal) return {};
  const sym = signal.token_symbol || address.slice(0, 6);
  const title = `$${sym} — Smart Money Signal · score ${Math.round(signal.score)}`;
  const desc = `${signal.buyer_count} top-PnL Solana wallets bought $${sym}. Live on Smart Money Signals.`;
  const ogUrl = `/api/og/signal/${signal.id}`;
  return {
    title,
    description: desc,
    openGraph: { title, description: desc, images: [ogUrl] },
    twitter: { card: "summary_large_image", title, description: desc, images: [ogUrl] }
  };
}

async function getToken(address: string) {
  const [metaResult, candlesResult, secResult] = await Promise.allSettled([
    safeTokenOverview(address),
    ohlcv(address, "15m", 96),
    tokenSecurity(address)
  ]);
  const meta = metaResult.status === "fulfilled" ? metaResult.value : null;
  const candles = candlesResult.status === "fulfilled"
    ? (candlesResult.value.items || []).map((c) => ({ t: c.unixTime * 1000, c: c.c }))
    : [];
  const security = secResult.status === "fulfilled" ? secResult.value : null;
  return { meta, candles, security };
}

async function getTokenAiSummary(params: {
  symbol: string;
  name: string;
  liquidity?: number | null;
  marketCap?: number | null;
  v24hUSD?: number | null;
  priceChange24h?: number | null;
  signalCount: number;
  buyerCount: number;
  totalBuyVol: number;
  riskTier: string;
  mintAuthActive: boolean;
  freezeAuthActive: boolean;
}): Promise<string> {
  const prompt = `You are a sharp Solana on-chain analyst. Summarize this token for a trader in 2 sentences.

Token: $${params.symbol} (${params.name})
Liquidity: ${params.liquidity ? "$" + Math.round(params.liquidity).toLocaleString() : "unknown"}
Market cap: ${params.marketCap ? "$" + Math.round(params.marketCap).toLocaleString() : "unknown"}
24h volume: ${params.v24hUSD ? "$" + Math.round(params.v24hUSD).toLocaleString() : "unknown"}
24h price change: ${params.priceChange24h != null ? params.priceChange24h.toFixed(1) + "%" : "unknown"}
Smart money signals fired: ${params.signalCount}
Tracked wallets that bought (24h): ${params.buyerCount}
Their combined buy volume: $${Math.round(params.totalBuyVol).toLocaleString()}
Risk tier: ${params.riskTier}
Mint authority active: ${params.mintAuthActive ? "YES" : "no"}
Freeze authority active: ${params.freezeAuthActive ? "YES" : "no"}

Write 2 sentences: (1) what the smart money data and token fundamentals tell us, (2) overall verdict — is this worth a position? Be direct, use numbers, no hedging, no emoji.`;

  // Priority: Grok (xAI) → Anthropic Claude → Groq Llama → rule-based.
  // Same precedence as the per-signal Telegram commentary.
  try {
    if (process.env.XAI_API_KEY) {
      const res = await fetch("https://api.x.ai/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.XAI_API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "grok-4-fast-non-reasoning", max_tokens: 180, temperature: 0.3,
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

  try {
    if (process.env.ANTHROPIC_API_KEY) {
      const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
      const msg = await client.messages.create({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 180,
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
        headers: { authorization: `Bearer ${process.env.GROQ_API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "llama-3.3-70b-versatile", max_tokens: 180, temperature: 0.3,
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
  if (params.signalCount === 0 && params.buyerCount === 0) {
    return `No tracked smart-money wallets have bought $${params.symbol} in the last 24 hours, suggesting little elite-trader interest. ${params.riskTier === "rug" ? "The risk profile is concerning — thin liquidity and concentrated holders make this high-risk." : "Monitor for fresh wallet accumulation before entering."}`;
  }
  return `${params.buyerCount} tracked smart-money wallet${params.buyerCount === 1 ? "" : "s"} bought $${Math.round(params.totalBuyVol / 1000)}k of $${params.symbol} in the last 24 hours across ${params.signalCount} signal${params.signalCount === 1 ? "" : "s"}. ${params.riskTier === "safe" ? "Token structure looks clean — this is one of the stronger setups in the feed." : params.riskTier === "rug" ? "Despite wallet activity, rug-tier risk flags warrant caution." : "Treat as speculative; size accordingly."}`;
}

async function getSignalsForToken(address: string) {
  const sb = publicClient();
  if (!sb) return [];
  const { data } = await sb
    .from("signals")
    .select("*")
    .eq("token_address", address)
    .order("detected_at", { ascending: false })
    .limit(20);
  return data || [];
}

async function getBuyersForToken(address: string) {
  const sb = publicClient();
  if (!sb) return [];
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  // Only fetch trades with real volume — Helius polling sometimes records
  // null/zero volume when neither leg of the swap was a quote token we
  // can price (rare but happens on niche AMMs). Showing $0 buys looks
  // broken to users; better to suppress them than display garbage.
  const { data } = await sb
    .from("trades")
    .select("wallet, block_time, volume_usd, price_usd, wallets!inner(label, rank, pnl_30d_usd)")
    .eq("token_address", address)
    .eq("side", "buy")
    .gte("block_time", since)
    .gt("volume_usd", 0)
    .order("block_time", { ascending: false })
    .limit(30);
  return data || [];
}

export default async function TokenPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  const [{ meta, candles, security }, signals, buyers] = await Promise.all([
    getToken(address),
    getSignalsForToken(address),
    getBuyersForToken(address)
  ]);

  if (!meta && signals.length === 0) notFound();

  // Resolve canonical symbol — Birdeye's safeTokenOverview synthesizes
  // address-slice fallbacks (e.g. "3Uit" for "3UitvHHB...pump") when a
  // token isn't indexed yet. Prefer a real symbol from any prior signal,
  // then real Birdeye meta, then null. We never display the fallback.
  const isAddressSlice = (sym: string | undefined) =>
    !!sym && address.toLowerCase().startsWith(sym.toLowerCase()) && sym.length <= 8;
  const signalSym = signals.find((s: any) => s.token_symbol && !isAddressSlice(s.token_symbol))?.token_symbol;
  const signalName = signals.find((s: any) => s.token_name)?.token_name;
  const realSymbol = signalSym || (isAddressSlice(meta?.symbol) ? null : meta?.symbol) || null;
  const realName = signalName || meta?.name || "";

  // Risk + AI summary
  const mintAuthActive = !!(security?.mintAuthority);
  const freezeAuthActive = !!(security?.freezeAuthority);
  // Pull top holder concentration from latest signal meta if available, otherwise null
  const latestMeta = signals[0]?.meta || {};
  const risk = assessRisk({
    liquidity: meta?.liquidity,
    v24hUSD: meta?.v24hUSD,
    marketCap: meta?.marketCap,
    topHolderPct: latestMeta.topHolderPct
  });
  const totalBuyVol = buyers.reduce((s: number, b: any) => s + (b.volume_usd || 0), 0);

  const aiSummary = await Promise.race([
    getTokenAiSummary({
      symbol: realSymbol || address.slice(0, 6),
      name: realName,
      liquidity: meta?.liquidity,
      marketCap: meta?.marketCap,
      v24hUSD: meta?.v24hUSD,
      priceChange24h: meta?.priceChange24hPercent,
      signalCount: signals.length,
      buyerCount: buyers.length,
      totalBuyVol,
      riskTier: risk.tier,
      mintAuthActive,
      freezeAuthActive
    }),
    new Promise<string>(r => setTimeout(() => r(""), 4000))
  ]);

  const sym = realSymbol || "Token";
  const name = realName;
  const price = meta?.price;
  const change = meta?.priceChange24hPercent;

  // Stat readout used in the hero — total smart-money buy volume across 24h
  // for the verified buyers, and the latest signal's score for a quick ID badge.
  const lastSignalScore = signals[0]?.score != null ? Math.round(signals[0].score) : null;

  // JSON-LD structured data — helps Google show the page as a rich result
  // when someone searches for the token symbol.
  const jsonLd = realSymbol
    ? {
        "@context": "https://schema.org",
        "@type": "WebPage",
        name: `$${sym} · Smart Money Signal`,
        description:
          `${signals.length} smart-money signal${signals.length === 1 ? "" : "s"} for $${sym} on Solana. ` +
          `Risk tier: ${tierLabel(risk.tier)}.`,
        url: `https://smart-money-sol.vercel.app/token/${address}`,
        about: {
          "@type": "FinancialProduct",
          name: `$${sym}`,
          description: realName || `Solana token ${address}`,
          identifier: address
        }
      }
    : null;

  return (
    <div className="space-y-6">
      {jsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      )}
      <div className="glass rounded-2xl p-6">
        <div className="flex items-start justify-between gap-6">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-3">
              {realSymbol ? (
                <h1 className="text-3xl font-bold">${sym}</h1>
              ) : (
                <h1 className="text-3xl font-bold text-muted">Untracked Token</h1>
              )}
              {name && <span className="text-muted">{name}</span>}
              {/* Risk tier badge — instant visual cue. Tooltip carries first 3 reasons. */}
              <span
                title={risk.reasons.slice(0, 3).join(" · ")}
                className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                  risk.tier === "safe"
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : risk.tier === "caution"
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                      : risk.tier === "risky"
                        ? "border-orange-500/40 bg-orange-500/10 text-orange-300"
                        : "border-red-500/40 bg-red-500/10 text-red-300"
                }`}
              >
                {tierEmoji(risk.tier)} {tierLabel(risk.tier)}
              </span>
              {lastSignalScore != null && (
                <span className="rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-accent">
                  Score {lastSignalScore}
                </span>
              )}
            </div>
            <div className="mt-2 flex items-center gap-2">
              <CopyAddress address={address} />
              <a
                href={`https://solscan.io/token/${address}`}
                target="_blank"
                rel="noopener"
                className="text-[10px] text-muted hover:text-accent2 hover:underline"
              >
                solscan ↗
              </a>
            </div>
          </div>
          <div className="text-right">
            {price != null && (
              <div className="font-mono text-2xl font-bold">${price.toPrecision(4)}</div>
            )}
            {change != null && (
              <div className={`text-sm ${change >= 0 ? "text-green" : "text-red"}`}>
                {change >= 0 ? "+" : ""}
                {change.toFixed(2)}% (24h)
              </div>
            )}
          </div>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-4">
          <Stat label="Liquidity" value={meta?.liquidity ? `$${Math.round(meta.liquidity).toLocaleString()}` : "—"} />
          <Stat label="Market cap" value={meta?.marketCap ? `$${Math.round(meta.marketCap).toLocaleString()}` : "—"} />
          <Stat label="24h vol" value={meta?.v24hUSD ? `$${Math.round(meta.v24hUSD).toLocaleString()}` : "—"} />
          <Stat label="Signals" value={signals.length.toString()} />
        </div>
        {/* Surface a clear note for tokens not yet indexed by Birdeye.
            Different reasoning for pump.fun pre-graduation vs other tokens. */}
        {!meta?.liquidity && !meta?.marketCap && !meta?.v24hUSD && (
          <div className="mt-3 rounded-xl border border-amber/20 bg-amber/5 p-3 text-xs text-amber">
            ⚠ Birdeye hasn&apos;t indexed liquidity / market cap / volume for this token yet —{" "}
            {address.toLowerCase().endsWith("pump")
              ? "common for fresh pump.fun tokens still on the bonding curve. Data fills in once it migrates to a DEX."
              : "could be a brand-new pair, very low volume, or temporary indexing lag. Try refreshing in a few minutes."}{" "}
            Trade buttons below still work.
          </div>
        )}

        <div className="mt-6">
          <div className="mb-2 text-xs uppercase tracking-wider text-muted">Trade now</div>
          <div className="mb-3">
            <PrimaryBuyButton tokenAddress={address} symbol={realSymbol} />
          </div>
          <TradeLinks tokenAddress={address} />
        </div>
        <div className="mt-4 flex flex-wrap gap-2 text-xs">
          <a
            href={`https://birdeye.so/token/${address}?chain=solana`}
            target="_blank"
            className="text-muted hover:text-accent2"
          >
            Birdeye →
          </a>
          <span className="text-muted">·</span>
          <a
            href={`https://dexscreener.com/solana/${address}`}
            target="_blank"
            className="text-muted hover:text-accent2"
          >
            Dexscreener →
          </a>
        </div>
      </div>

      {/* AI Token Summary */}
      {aiSummary && (
        <div className="relative glass overflow-hidden rounded-2xl border border-accent/20 p-5" style={{ background: "rgba(124,92,255,0.04)" }}>
          <div className="absolute inset-x-0 top-0 h-px" style={{ background: "linear-gradient(90deg,transparent,#7c5cff55,transparent)" }} />
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent/20 text-sm text-accent">✦</div>
            <div className="flex-1 min-w-0">
              <div className="mb-1.5 flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-accent">AI Summary</span>
                <span className="text-[10px] text-muted">{process.env.XAI_API_KEY ? "Grok" : process.env.ANTHROPIC_API_KEY ? "Claude" : process.env.GROQ_API_KEY ? "Groq" : "Rule-based"}</span>
              </div>
              <p className="text-sm leading-relaxed">{aiSummary}</p>
            </div>
          </div>
        </div>
      )}

      {/* AI Summary above already covers the read for this token. The
          per-signal Commentary belongs on /signal/[id], not here — having
          both panels back-to-back was redundant. */}

      {candles.length > 0 && (
        <div className="glass rounded-2xl p-6">
          <div className="mb-4 text-sm font-semibold">24h price (15m candles)</div>
          <PriceChart data={candles} />
        </div>
      )}

      <Rotation tokenAddress={address} />

      <div className="glass rounded-2xl p-4 text-center text-sm text-muted">
        <a
          href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(
            `🚨 Smart Money Signal: $${meta?.symbol || address.slice(0, 6)} — multiple top Solana wallets just bought.\n\n#Birdeye #${meta?.symbol || address.slice(0, 6)} #Solana`
          )}&url=${encodeURIComponent(`https://smart-money-sol.vercel.app/token/${address}`)}`}
          target="_blank"
          className="inline-flex items-center gap-2 rounded-md border border-border bg-panel px-4 py-2 hover:border-accent hover:text-text"
        >
          Share this signal on X →
        </a>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Smart-money buys (24h)</h2>
          {buyers.length === 0 ? (
            <div className="text-sm text-muted">No tracked-wallet buys in the last 24h.</div>
          ) : (
            <ul className="space-y-2 text-sm">
              {buyers.map((b: any, i: number) => (
                <li key={i} className="flex items-center justify-between border-b border-border/50 pb-2">
                  <Link href={`/wallet/${b.wallet}`} className="hover:text-accent">
                    <span className="font-medium">{b.wallets?.label || "Wallet"}</span>
                    <span className="ml-2 font-mono text-[10px] text-muted">
                      {b.wallet.slice(0, 6)}…{b.wallet.slice(-4)}
                    </span>
                  </Link>
                  <div className="text-right text-xs">
                    <div className="font-mono text-text">
                      ${Math.round(b.volume_usd || 0).toLocaleString()}
                    </div>
                    <div className="text-muted">
                      {new Date(b.block_time).toLocaleTimeString()}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Signal history</h2>
          {signals.length === 0 ? (
            <div className="text-sm text-muted">No signals yet for this token.</div>
          ) : (
            <ul className="space-y-2 text-sm">
              {signals.map((s: any) => (
                <li key={s.id} className="flex items-center justify-between border-b border-border/50 pb-2">
                  <Link href={`/signal/${s.id}`} className="hover:text-accent">
                    <span className="rounded bg-panel2 px-1.5 py-0.5 font-mono text-xs">{Math.round(s.score)}</span>
                    <span className="ml-2 text-muted">{new Date(s.detected_at).toLocaleString()}</span>
                    <span className="ml-2 text-xs text-muted">{s.buyer_count} buyers</span>
                  </Link>
                  <div className="flex items-center gap-2 text-xs">
                    {s.peak_pct != null && s.peak_pct > 5 && (
                      <span className="rounded-md border border-green/30 bg-green/10 px-2 py-0.5 font-mono font-semibold text-green">
                        🏔 {s.peak_pct >= 0 ? "+" : ""}{s.peak_pct.toFixed(0)}%
                      </span>
                    )}
                    {s.pnl_pct != null && (
                      <span className={`font-mono ${s.pnl_pct >= 0 ? "text-green" : "text-red"}`}>
                        {s.pnl_pct >= 0 ? "+" : ""}{s.pnl_pct.toFixed(1)}% now
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-panel2 p-3">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className="mt-1 font-mono text-sm font-semibold">{value}</div>
    </div>
  );
}
