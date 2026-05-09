"use client";
import Link from "next/link";
import { assessRisk, tierColor, tierLabel } from "@/lib/risk";
import { QuickActions } from "./QuickActions";
import { InfoTip } from "./Tooltip";

// Tiny replacement for date-fns formatDistanceToNow (saves ~28KB gzip in
// the home page client bundle since SignalCard renders 30x).
function timeAgo(date: string | Date): string {
  const ms = Date.now() - new Date(date).getTime();
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? "" : "s"}`;
  const days = Math.floor(hrs / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

function MiniBuyButton({ tokenAddress, sym }: { tokenAddress: string; sym: string }) {
  // Smart routing: pump tokens go to Pump.fun (works pre-graduation),
  // everything else goes to Axiom (handles bonding curves AND DEX-listed tokens).
  const isPump = tokenAddress.toLowerCase().endsWith("pump");
  // Only show $sym in tooltip if it's a real symbol (not address-slice)
  const isAddressSlice = sym && tokenAddress.toLowerCase().startsWith(sym.toLowerCase()) && sym.length <= 8;
  const tooltipSym = isAddressSlice ? "this token" : `$${sym}`;
  const route = isPump
    ? { url: `https://pump.fun/coin/${tokenAddress}`, label: "🚀 Buy", title: `Buy ${tooltipSym} on Pump.fun` }
    : { url: `https://axiom.trade/meme/${tokenAddress}`, label: "⚡ Buy", title: `Buy ${tooltipSym} on Axiom` };
  return (
    <a
      href={route.url}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => e.stopPropagation()}
      title={route.title}
      className="inline-flex items-center gap-1 rounded-md bg-gradient-to-r from-green to-accent2 px-2.5 py-1 text-[11px] font-bold text-bg hover:opacity-90"
    >
      {route.label}
    </a>
  );
}

function ShareButton({
  id,
  sym,
  score,
  buyerCount,
  peakPct
}: {
  id: number;
  sym: string;
  score: number;
  buyerCount?: number;
  peakPct?: number | null;
}) {
  function share(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    // Cache-bust the OG card so X re-scrapes with fresh image
    const url = `https://smart-money-sol.vercel.app/signal/${id}?v=${Date.now()}`;

    // Compose tweet with peak % if available, tag @birdeye_data
    const peakLine = peakPct != null && peakPct > 0
      ? ` · 🏔 +${peakPct.toFixed(0)}% peak`
      : "";
    const buyerLine = buyerCount && buyerCount > 1
      ? `${buyerCount} elite wallets agreed`
      : "elite wallet bought";

    const text = `🚨 Smart money signal: $${sym}\n\n${buyerLine}${peakLine}\nScore ${Math.round(score)}/100\n\nLive on @birdeye_data 👇`;
    const tweetUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
    window.open(tweetUrl, "_blank", "noopener,noreferrer");
  }

  return (
    <button
      onClick={share}
      title="Share on X — auto-tags @birdeye_data + unfurls signal card"
      className="flex h-6 items-center gap-1 rounded-md border border-border bg-panel px-1.5 text-[10px] font-bold text-muted hover:border-accent hover:text-text"
    >
      <svg className="h-2.5 w-2.5" viewBox="0 0 24 24" fill="currentColor">
        <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
      </svg>
      Share
    </button>
  );
}

type Signal = {
  id: number;
  token_address: string;
  token_symbol: string | null;
  token_name: string | null;
  detected_at: string;
  score: number;
  buyer_count: number;
  combined_volume_usd: number;
  price_at_signal: number | null;
  price_now: number | null;
  pnl_pct: number | null;
  pnl_1h_pct?: number | null;
  pnl_6h_pct?: number | null;
  pnl_24h_pct?: number | null;
  peak_pct?: number | null;
  kind?: string | null;
  meta: any;
};

function scoreColor(s: number) {
  if (s >= 80) return "text-green border-green/30 bg-green/5";
  if (s >= 60) return "text-amber border-amber/30 bg-amber/5";
  if (s >= 40) return "text-accent2 border-accent2/30 bg-accent2/5";
  return "text-muted border-border bg-panel2";
}

function scoreTier(s: number): { label: string; color: string } {
  if (s >= 80) return { label: "CONVICTION", color: "text-green" };
  if (s >= 60) return { label: "STRONG", color: "text-amber" };
  if (s >= 40) return { label: "MONITOR", color: "text-accent2" };
  return { label: "WATCH", color: "text-muted" };
}

function pnlColor(p: number | null) {
  if (p == null) return "text-muted";
  if (p > 0) return "text-green";
  if (p < 0) return "text-red";
  return "text-muted";
}

function formatLiq(n: number | null | undefined) {
  if (!n) return "—";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}k`;
  return `$${n.toFixed(0)}`;
}

export function SignalCard({ s }: { s: Signal }) {
  const sym = s.token_symbol || s.token_address.slice(0, 6);
  const risk = assessRisk({
    liquidity: s.meta?.liquidity,
    topHolderPct: s.meta?.topHolderPct,
    v24hUSD: s.meta?.v24hUSD,
    marketCap: s.meta?.marketCap
  });
  const liq = formatLiq(s.meta?.liquidity);
  const mcap = formatLiq(s.meta?.marketCap);

  return (
    <div className="glass group relative overflow-hidden rounded-2xl p-5 transition hover:border-accent/50 hover:bg-panel">
      {s.score >= 70 && (
        <div
          className="absolute inset-x-0 top-0 h-px"
          style={{
            background: "linear-gradient(90deg, transparent, #7c5cff, transparent)"
          }}
        />
      )}

      <Link
        href={`/signal/${s.id}`}
        className="absolute inset-0 z-0"
        aria-label={`View signal for ${sym}`}
      />
      <div className="relative z-10 flex items-start justify-between gap-4">
        <Link href={`/signal/${s.id}`} className="min-w-0 hover:text-accent">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="truncate text-xl font-bold">${sym}</span>
            <span className={`rounded-md border border-current/30 bg-current/5 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${scoreTier(s.score).color}`}>
              {scoreTier(s.score).label}
            </span>
            <span className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${tierColor(risk.tier)} border-current/30`}>
              {tierLabel(risk.tier)}
            </span>
          </div>
          {s.token_name && (
            <div className="mt-0.5 truncate text-sm text-muted">{s.token_name}</div>
          )}
          <div className="mt-1 font-mono text-[10px] text-muted">
            {s.token_address.slice(0, 8)}…{s.token_address.slice(-6)}
          </div>
        </Link>
        <div
          className={`flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-xl border ${scoreColor(s.score)}`}
          title={`Score ${Math.round(s.score)}/100 — combined buyer rank, volume, and recency`}
        >
          <div className="font-mono text-xl font-bold leading-none">{Math.round(s.score)}</div>
          <div className="text-[8px] uppercase tracking-wider opacity-70">score</div>
        </div>
      </div>

      <div className="relative z-10 mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {s.kind === "stealth" ? (
          <>
            <Stat
              label="Growth"
              value={
                s.meta?.stealthGrowthPct != null
                  ? `+${Number(s.meta.stealthGrowthPct).toFixed(1)}%`
                  : "—"
              }
              sub="holders"
              highlight
            />
            <Stat
              label="Holders"
              value={
                s.meta?.stealthOldHolders != null && s.meta?.stealthCurrentHolders != null
                  ? `${s.meta.stealthOldHolders} → ${s.meta.stealthCurrentHolders}`
                  : "—"
              }
              sub="accumulating"
            />
            <Stat label="Liquidity" value={liq} />
            <Stat label="Mkt Cap" value={mcap} />
          </>
        ) : s.kind === "bleed" ? (
          <>
            <Stat
              label="Drop"
              value={
                s.meta?.stealthGrowthPct != null
                  ? `${Number(s.meta.stealthGrowthPct).toFixed(1)}%`
                  : "—"
              }
              sub="holders"
              highlight
            />
            <Stat
              label="Holders"
              value={
                s.meta?.stealthOldHolders != null && s.meta?.stealthCurrentHolders != null
                  ? `${s.meta.stealthOldHolders} → ${s.meta.stealthCurrentHolders}`
                  : "—"
              }
              sub="distributing"
            />
            <Stat label="Liquidity" value={liq} />
            <Stat label="Mkt Cap" value={mcap} />
          </>
        ) : s.kind === "graduation" ? (
          <>
            <Stat label="Status" value="🎓 GRAD" sub="pump → ray" highlight />
            <Stat label="Liquidity" value={liq} sub="raydium" />
            <Stat label="Mkt Cap" value={mcap} />
            <Stat label="Vol 24h" value={formatLiq(s.combined_volume_usd)} sub="combined" />
          </>
        ) : (
          <>
            <Stat label="Buyers" value={`${s.buyer_count}`} sub="top wallets" highlight />
            <Stat label="Volume" value={formatLiq(s.combined_volume_usd)} sub="combined" />
            <Stat label="Liquidity" value={liq} />
            <Stat label="Mkt Cap" value={mcap} />
          </>
        )}
      </div>

      {/* Buyer rank badges */}
      {s.meta?.buyerRanks && Array.isArray(s.meta.buyerRanks) && s.meta.buyerRanks.length > 0 && (
        <div className="relative z-10 mt-2 flex flex-wrap gap-1">
          {(s.meta.buyerRanks as number[]).slice(0, 5).map((rank: number, i: number) => (
            <span
              key={i}
              className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                rank <= 10 ? "bg-green/20 text-green" :
                rank <= 30 ? "bg-accent2/20 text-accent2" :
                rank <= 60 ? "bg-accent/20 text-accent" :
                "bg-panel2 text-muted"
              }`}
            >
              #{rank}
            </span>
          ))}
        </div>
      )}

      <div className="relative z-10 mt-4 border-t border-border/50 pt-3">
        {/* Interval PnL row */}
        {(s.pnl_1h_pct != null || s.pnl_6h_pct != null || s.pnl_24h_pct != null) && (
          <div className="mb-2 flex gap-3 text-xs">
            {s.pnl_1h_pct != null && (
              <span className={`font-mono ${pnlColor(s.pnl_1h_pct)}`}>
                1h {s.pnl_1h_pct > 0 ? "+" : ""}{s.pnl_1h_pct.toFixed(1)}%
              </span>
            )}
            {s.pnl_6h_pct != null && (
              <span className={`font-mono ${pnlColor(s.pnl_6h_pct)}`}>
                6h {s.pnl_6h_pct > 0 ? "+" : ""}{s.pnl_6h_pct.toFixed(1)}%
              </span>
            )}
            {s.pnl_24h_pct != null && (
              <span className={`font-mono font-semibold ${pnlColor(s.pnl_24h_pct)}`}>
                24h {s.pnl_24h_pct > 0 ? "+" : ""}{s.pnl_24h_pct.toFixed(1)}%
              </span>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-y-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-muted">{timeAgo(s.detected_at)} ago</span>
            {s.kind === "sell" && (
              <span className="rounded-full bg-red/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-red">exit</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* Peak badge — shown when peak is meaningfully above current price */}
            {s.peak_pct != null && s.peak_pct > 5 && (s.pnl_pct == null || s.peak_pct > (s.pnl_pct ?? 0) + 10) && (
              <span
                className="flex items-center gap-1 rounded-md border border-green/30 bg-green/10 px-2 py-0.5 font-mono text-xs font-semibold text-green"
                title={`Peak return since signal: +${s.peak_pct.toFixed(1)}%`}
              >
                🏔 +{s.peak_pct.toFixed(0)}%
              </span>
            )}
            {s.pnl_pct != null ? (
              <span
                className={`flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-sm font-bold ${
                  s.pnl_pct > 5 ? "bg-green/15 text-green" :
                  s.pnl_pct > 0 ? "bg-green/10 text-green" :
                  s.pnl_pct < -5 ? "bg-red/15 text-red" :
                  s.pnl_pct < 0 ? "bg-red/10 text-red" :
                  "bg-panel2 text-muted"
                }`}
              >
                <span>{s.pnl_pct > 0 ? "▲" : s.pnl_pct < 0 ? "▼" : "—"}</span>
                <span>{s.pnl_pct > 0 ? "+" : ""}{s.pnl_pct.toFixed(1)}%</span>
              </span>
            ) : s.kind === "stealth" || s.kind === "bleed" || s.kind === "graduation" ? (
              // Stealth / bleed / graduation don't have meaningful price PnL —
              // their metric is holder growth (already shown in the stat tiles
              // above) or graduation-event status. Skip the 'tracking…' pill
              // since it would never populate for fresh pump.fun mints.
              null
            ) : (
              <span className="text-[10px] text-muted italic">tracking…</span>
            )}
            {s.kind !== "sell" && <MiniBuyButton tokenAddress={s.token_address} sym={sym} />}
            <ShareButton id={s.id} sym={sym} score={s.score} buyerCount={s.buyer_count} peakPct={s.peak_pct} />
            <QuickActions tokenAddress={s.token_address} symbol={s.token_symbol} signalId={s.id} />
          </div>
        </div>
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  highlight
}: {
  label: string;
  value: string;
  sub?: string;
  highlight?: boolean;
}) {
  return (
    <div>
      <div className="text-[9px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`font-mono text-sm font-bold ${highlight ? "text-accent2" : "text-text"}`}>{value}</div>
      {sub && <div className="text-[9px] text-muted">{sub}</div>}
    </div>
  );
}
