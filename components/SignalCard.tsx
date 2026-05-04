"use client";
import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { assessRisk, tierColor, tierLabel } from "@/lib/risk";
import { QuickActions } from "./QuickActions";
import { InfoTip } from "./Tooltip";

function ShareButton({ id, sym, score }: { id: number; sym: string; score: number }) {
  function share() {
    const url = `https://smart-money-sol.vercel.app/signal/${id}`;
    const text = `🚨 Smart money signal: $${sym} — score ${Math.round(score)}/100\n${url}`;
    if (navigator.share) {
      navigator.share({ title: `$${sym} signal`, text, url }).catch(() => {});
    } else {
      navigator.clipboard.writeText(url).then(() => {
        const btn = document.getElementById(`share-${id}`);
        if (btn) { btn.textContent = "✓"; setTimeout(() => { btn.textContent = "⬆"; }, 1200); }
      });
    }
  }
  return (
    <button
      id={`share-${id}`}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); share(); }}
      title="Share signal"
      className="flex h-6 w-6 items-center justify-center rounded-md border border-border bg-panel text-xs text-muted hover:border-accent hover:text-accent"
    >
      ⬆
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
  meta: any;
};

function scoreColor(s: number) {
  if (s >= 80) return "text-green border-green/30 bg-green/5";
  if (s >= 60) return "text-amber border-amber/30 bg-amber/5";
  if (s >= 40) return "text-accent2 border-accent2/30 bg-accent2/5";
  return "text-muted border-border bg-panel2";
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
    v24hUSD: s.meta?.v24hUSD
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
          <div className="flex items-baseline gap-2">
            <span className="truncate text-xl font-bold">${sym}</span>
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

      <div className="relative z-10 mt-4 grid grid-cols-4 gap-3 text-sm">
        <Stat label="Buyers" value={`${s.buyer_count}`} sub="top wallets" highlight />
        <Stat label="Volume" value={formatLiq(s.combined_volume_usd)} sub="combined" />
        <Stat label="Liquidity" value={liq} />
        <Stat label="Mkt Cap" value={mcap} />
      </div>

      <div className="relative z-10 mt-4 flex items-center justify-between border-t border-border/50 pt-3 text-xs">
        <span className="text-muted">{formatDistanceToNow(new Date(s.detected_at))} ago</span>
        <div className="flex items-center gap-3">
          {s.pnl_pct != null ? (
            <span className={`flex items-center gap-1 font-mono font-semibold ${pnlColor(s.pnl_pct)}`}>
              <span>{s.pnl_pct > 0 ? "▲" : s.pnl_pct < 0 ? "▼" : "—"}</span>
              <span>
                {s.pnl_pct > 0 ? "+" : ""}
                {s.pnl_pct.toFixed(1)}%
              </span>
            </span>
          ) : (
            <span className="text-muted">tracking…</span>
          )}
          <ShareButton id={s.id} sym={sym} score={s.score} />
          <QuickActions tokenAddress={s.token_address} symbol={s.token_symbol} signalId={s.id} />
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
