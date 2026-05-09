"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

/**
 * Polls /api/signals every 15s for new signals fired since the page loaded.
 * Pops a slide-in toast in the top-right when a new one arrives — gives the
 * site a true "live" feel without needing SSE infrastructure.
 *
 * The latest-signal-id baseline is captured on mount; we only show toasts for
 * signals newer than that. Stale-on-arrival signals don't blast the user.
 */

type Toast = {
  id: number;
  symbol: string | null;
  kind: string | null;
  score: number;
  growth?: number | null;
};

const KIND_STYLE: Record<string, { emoji: string; label: string; color: string }> = {
  buy: { emoji: "🚨", label: "Cluster", color: "text-green border-green/40 bg-green/10" },
  sell: { emoji: "🔴", label: "Exit", color: "text-red-300 border-red-400/40 bg-red-400/10" },
  stealth: { emoji: "🦅", label: "Stealth", color: "text-cyan-300 border-cyan-400/40 bg-cyan-400/10" },
  bleed: { emoji: "🩸", label: "Bleed", color: "text-red-300 border-red-400/40 bg-red-400/10" },
  graduation: { emoji: "🎓", label: "Graduated", color: "text-purple-300 border-purple-400/40 bg-purple-400/10" }
};

export function LiveSignalToast() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const lastIdRef = useRef<number | null>(null);
  const inited = useRef(false);

  useEffect(() => {
    let stopped = false;

    async function poll() {
      try {
        const res = await fetch("/api/signals?limit=5", { cache: "no-store" });
        if (!res.ok) return;
        const j = await res.json();
        const rows: any[] = Array.isArray(j) ? j : j.signals || j.data || [];
        if (!rows.length) return;
        // Order: newest first. Track max ID for next-poll comparison.
        const maxId = Math.max(...rows.map((r) => r.id || 0));
        if (!inited.current) {
          lastIdRef.current = maxId;
          inited.current = true;
          return;
        }
        const newOnes = rows.filter((r) => r.id > (lastIdRef.current ?? 0));
        if (newOnes.length) {
          lastIdRef.current = maxId;
          if (stopped) return;
          // Cap at 3 visible toasts; newest at top.
          setToasts((prev) =>
            [
              ...newOnes.slice(0, 3).map((r) => ({
                id: r.id,
                symbol: r.token_symbol,
                kind: r.kind,
                score: r.score,
                growth: r.meta?.stealthGrowthPct
              })),
              ...prev
            ].slice(0, 3)
          );
        }
      } catch {
        // network blips fine — try again in 15s
      }
    }

    poll();
    const id = setInterval(poll, 15000);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, []);

  function dismiss(id: number) {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }

  if (!toasts.length) return null;

  return (
    <div className="pointer-events-none fixed right-4 top-20 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
      {toasts.map((t) => {
        const style = KIND_STYLE[t.kind || "buy"] || KIND_STYLE.buy;
        return (
          <div
            key={t.id}
            className={`pointer-events-auto rounded-xl border ${style.color} backdrop-blur p-3 shadow-2xl shadow-black/40 animate-fade-in-right`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-current opacity-75"></span>
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-current"></span>
                </span>
                <span>
                  {style.emoji} {style.label} just fired
                </span>
              </div>
              <button
                onClick={() => dismiss(t.id)}
                className="text-xs text-muted hover:text-text"
                aria-label="Dismiss"
              >
                ×
              </button>
            </div>
            <div className="mt-1.5 text-base font-bold text-text">${t.symbol || "?"}</div>
            <div className="text-[11px] text-muted">
              Score {Math.round(t.score)}/100
              {typeof t.growth === "number" ? ` · ${t.growth >= 0 ? "+" : ""}${t.growth.toFixed(1)}% holders` : ""}
            </div>
            <Link
              href={`/signal/${t.id}`}
              className="mt-2 inline-block text-xs font-medium underline hover:no-underline"
            >
              View signal →
            </Link>
          </div>
        );
      })}
    </div>
  );
}
