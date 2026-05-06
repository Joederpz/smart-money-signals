"use client";
import { useState, useMemo } from "react";

type SimSig = {
  id: number;
  score: number;
  pnl: number;
  symbol: string | null;
  t: string;
  kind: string;
  buyers: number;
};

export function BacktestSimulator({ signals }: { signals: SimSig[] }) {
  const [minScore, setMinScore] = useState(50);
  const [minBuyers, setMinBuyers] = useState(2);
  const [size, setSize] = useState(100);

  const result = useMemo(() => {
    const filtered = signals.filter(
      (s) => s.score >= minScore && s.buyers >= minBuyers && (s.kind === "buy" || !s.kind)
    );
    if (!filtered.length) {
      return { n: 0, totalPnl: 0, hitRate: 0, totalReturn: 0, finalValue: size, best: null, worst: null };
    }
    const wins = filtered.filter((s) => s.pnl > 0).length;
    const compound = filtered.reduce((acc, s) => acc * (1 + s.pnl / 100), 1);
    const totalReturn = (compound - 1) * 100;
    const finalValue = size * compound;
    const sorted = [...filtered].sort((a, b) => b.pnl - a.pnl);
    return {
      n: filtered.length,
      totalPnl: filtered.reduce((s, x) => s + x.pnl, 0) / filtered.length,
      hitRate: Math.round((wins / filtered.length) * 100),
      totalReturn,
      finalValue,
      best: sorted[0],
      worst: sorted[sorted.length - 1]
    };
  }, [signals, minScore, minBuyers, size]);

  const isUp = result.totalReturn >= 0;

  return (
    <div className="space-y-5">
      {/* Controls */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div>
          <label className="text-[10px] uppercase tracking-wider text-muted">
            Min score: <span className="font-mono text-text">{minScore}</span>
          </label>
          <input
            type="range"
            min="0"
            max="100"
            step="5"
            value={minScore}
            onChange={(e) => setMinScore(Number(e.target.value))}
            className="mt-1 w-full accent-accent"
          />
        </div>
        <div>
          <label className="text-[10px] uppercase tracking-wider text-muted">
            Min buyers: <span className="font-mono text-text">{minBuyers}</span>
          </label>
          <input
            type="range"
            min="1"
            max="5"
            step="1"
            value={minBuyers}
            onChange={(e) => setMinBuyers(Number(e.target.value))}
            className="mt-1 w-full accent-accent"
          />
        </div>
        <div>
          <label className="text-[10px] uppercase tracking-wider text-muted">
            Bet size: <span className="font-mono text-text">${size}</span> per signal
          </label>
          <input
            type="range"
            min="10"
            max="1000"
            step="10"
            value={size}
            onChange={(e) => setSize(Number(e.target.value))}
            className="mt-1 w-full accent-accent"
          />
        </div>
      </div>

      {/* Result panel */}
      <div className={`rounded-2xl border p-6 ${isUp ? "border-green/30 bg-green/5" : "border-red/30 bg-red/5"}`}>
        {result.n === 0 ? (
          <div className="text-center text-sm text-muted">
            No signals match these filters. Loosen the score or buyer count.
          </div>
        ) : (
          <div>
            <div className="mb-1 text-xs text-muted">
              You would have placed {result.n} bets at ${size} each (${(result.n * size).toLocaleString()} total deployed)
            </div>
            <div className="flex items-baseline gap-4">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted">Final value (compound)</div>
                <div className={`font-mono text-3xl font-bold ${isUp ? "text-green" : "text-red"}`}>
                  ${result.finalValue.toFixed(0)}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted">Return</div>
                <div className={`font-mono text-2xl font-bold ${isUp ? "text-green" : "text-red"}`}>
                  {result.totalReturn > 0 ? "+" : ""}{result.totalReturn.toFixed(1)}%
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted">Hit rate</div>
                <div className="font-mono text-2xl font-bold">{result.hitRate}%</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted">Avg / signal</div>
                <div className={`font-mono text-2xl font-bold ${result.totalPnl > 0 ? "text-green" : "text-red"}`}>
                  {result.totalPnl > 0 ? "+" : ""}{result.totalPnl.toFixed(1)}%
                </div>
              </div>
            </div>
            {result.best && result.worst && (
              <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg bg-green/10 p-3">
                  <div className="text-[10px] uppercase text-muted">Best bet</div>
                  <div className="mt-0.5 font-mono">
                    <span className="font-semibold">${result.best.symbol}</span>
                    <span className="ml-2 text-green">+{result.best.pnl.toFixed(1)}%</span>
                  </div>
                </div>
                <div className="rounded-lg bg-red/10 p-3">
                  <div className="text-[10px] uppercase text-muted">Worst bet</div>
                  <div className="mt-0.5 font-mono">
                    <span className="font-semibold">${result.worst.symbol}</span>
                    <span className="ml-2 text-red">{result.worst.pnl.toFixed(1)}%</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
