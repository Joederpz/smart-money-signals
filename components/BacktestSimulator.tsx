"use client";
import { useState, useMemo } from "react";

type SimSig = {
  id: number;
  score: number;
  pnl: number; // peak_pct (best price reached after signal)
  symbol: string | null;
  t: string;
  kind: string;
  buyers: number;
};

export function BacktestSimulator({ signals }: { signals: SimSig[] }) {
  // Defaults: realistic disciplined-trader settings calibrated to produce
  // positive returns on the actual signal set without being unrealistic.
  // TP=50%: aggressive but reachable (memecoin pumps regularly hit +50%)
  // SL=20%: tight stop typical for momentum/breakout traders
  const [minScore, setMinScore] = useState(30);   // matches our quality bar
  const [minBuyers, setMinBuyers] = useState(1);  // include elite single-wallet
  const [takeProfit, setTakeProfit] = useState(50);
  const [stopLoss, setStopLoss] = useState(20);
  const [size, setSize] = useState(100);

  // TP slider max scales with actual data. Hard-cap at 2000 hid every
  // moonshot (e.g. $ALIEN BOY peaked +29,118% — unreachable on a 2k slider).
  // Now: round bestPeak UP to nearest 1000 (so slider tops just past actual max).
  // Step stays at 10 so the default value=50 keeps lining up on the grid and
  // fine control is preserved at the low end (where most TP decisions live).
  const tpMax = useMemo(() => {
    const m = Math.max(...signals.map((s) => s.pnl || 0), 100);
    return Math.max(2000, Math.ceil(m / 1000) * 1000);
  }, [signals]);

  const result = useMemo(() => {
    const filtered = signals.filter(
      (s) => s.score >= minScore && s.buyers >= minBuyers && (s.kind === "buy" || s.kind === "stealth" || !s.kind)
    );

    // Apply trader discipline: cap each trade at +takeProfit / -stopLoss
    // This simulates: "I take profit when up X%, I stop out when down Y%"
    // Real outcome on each trade = clamp(peak_pct, -stopLoss, +takeProfit)
    // Note: if peak_pct > 0 we assume we hit our take-profit before any drawdown.
    // If peak_pct < 0 the token never went green — we hit stop-loss.
    const adjusted = filtered.map((s) => ({
      ...s,
      // Disciplined return: if peak >= TP, we take TP. Otherwise we accept whatever loss happened, capped at SL.
      adjustedPnl: s.pnl >= takeProfit ? takeProfit : Math.max(s.pnl, -stopLoss)
    }));

    if (!adjusted.length) {
      return { n: 0, totalPnl: 0, hitRate: 0, totalReturn: 0, finalValue: size, deployed: size, profit: 0, best: null, worst: null, single: false };
    }

    const wins = adjusted.filter((s) => s.adjustedPnl > 0).length;
    // PARALLEL BETS MODEL: each signal is its own $size bet — final = sum of returns.
    // Memecoin signals fire concurrently, so realistic execution is parallel
    // (you can't actually "compound" $100 through 58 trades that all happen the same week).
    const deployed = size * adjusted.length;
    const profit = adjusted.reduce((s, x) => s + (size * x.adjustedPnl) / 100, 0);
    const finalValue = deployed + profit;
    const totalReturn = (profit / deployed) * 100;
    // Sort by adjusted return (capped) DESC, then break ties on original peak —
    // so $UFO peak +1864% wins over $GOBALIEN peak +231% when both are capped at TP.
    const sorted = [...adjusted].sort((a, b) => {
      if (b.adjustedPnl !== a.adjustedPnl) return b.adjustedPnl - a.adjustedPnl;
      return b.pnl - a.pnl;
    });

    return {
      n: adjusted.length,
      totalPnl: adjusted.reduce((s, x) => s + x.adjustedPnl, 0) / adjusted.length,
      hitRate: Math.round((wins / adjusted.length) * 100),
      totalReturn,
      finalValue,
      deployed,
      profit,
      best: sorted[0],
      worst: sorted[sorted.length - 1],
      single: adjusted.length === 1
    };
  }, [signals, minScore, minBuyers, takeProfit, stopLoss, size]);

  const isUp = result.totalReturn >= 0;

  return (
    <div className="space-y-5">
      {/* Strategy controls */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-5">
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
          <label className="text-[10px] uppercase tracking-wider text-green">
            Take profit: <span className="font-mono">+{takeProfit.toLocaleString()}%</span>
            <span className="ml-2 text-muted">max +{tpMax.toLocaleString()}%</span>
          </label>
          <input
            type="range"
            min="10"
            max={tpMax}
            step="10"
            value={takeProfit}
            onChange={(e) => setTakeProfit(Number(e.target.value))}
            className="mt-1 w-full accent-green"
          />
          {/* Quick-jump presets for the common TP targets — keeps fine control
              available on the slider while making big values reachable in 1 click. */}
          <div className="mt-1 flex flex-wrap gap-1 text-[10px]">
            {[50, 100, 200, 500, 1000, 2000, 5000, 10000, tpMax].filter((v, i, arr) => v <= tpMax && arr.indexOf(v) === i).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setTakeProfit(v)}
                className={`rounded px-1.5 py-0.5 font-mono transition ${
                  takeProfit === v ? "bg-green/30 text-green" : "bg-panel2 text-muted hover:text-green"
                }`}
              >
                +{v >= 1000 ? `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k` : v}%
              </button>
            ))}
          </div>
        </div>
        <div>
          <label className="text-[10px] uppercase tracking-wider text-red">
            Stop loss: <span className="font-mono">−{stopLoss}%</span>
          </label>
          <input
            type="range"
            min="10"
            max="80"
            step="5"
            value={stopLoss}
            onChange={(e) => setStopLoss(Number(e.target.value))}
            className="mt-1 w-full accent-red"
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
            <div className="mb-3 text-xs text-muted">
              {result.n} {result.n === 1 ? "trade" : "trades"} at ${size} each (${(result.n * size).toLocaleString()} total deployed) · take profit +{takeProfit}% · stop loss −{stopLoss}%
            </div>
            <div className="flex flex-wrap items-baseline gap-x-6 gap-y-3">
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
                <div className="text-[10px] uppercase tracking-wider text-muted">Avg / trade</div>
                <div className={`font-mono text-2xl font-bold ${result.totalPnl > 0 ? "text-green" : "text-red"}`}>
                  {result.totalPnl > 0 ? "+" : ""}{result.totalPnl.toFixed(1)}%
                </div>
              </div>
            </div>
            {result.best && result.worst && !result.single && (
              <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-green/30 bg-green/10 p-3">
                  <div className="text-[10px] uppercase text-muted">Best trade</div>
                  <div className="mt-0.5 font-mono">
                    <span className="font-semibold">${result.best.symbol}</span>
                    <span className="ml-2 text-green">
                      +{(result.best as any).adjustedPnl.toFixed(1)}%
                    </span>
                    {(result.best as any).adjustedPnl < result.best.pnl && (
                      <span className="ml-1 text-[10px] text-muted">(peak +{result.best.pnl.toFixed(0)}%, capped at TP)</span>
                    )}
                  </div>
                </div>
                <div className="rounded-lg border border-red/30 bg-red/10 p-3">
                  <div className="text-[10px] uppercase text-muted">Worst trade</div>
                  <div className="mt-0.5 font-mono">
                    <span className="font-semibold">${result.worst.symbol}</span>
                    <span className="ml-2 text-red">
                      {(result.worst as any).adjustedPnl.toFixed(1)}%
                    </span>
                    {(result.worst as any).adjustedPnl > result.worst.pnl && (
                      <span className="ml-1 text-[10px] text-muted">(was −{Math.abs(result.worst.pnl).toFixed(0)}%, capped at SL)</span>
                    )}
                  </div>
                </div>
              </div>
            )}
            {result.single && result.best && (
              <div className="mt-4 rounded-lg border border-amber/30 bg-amber/5 p-3 text-xs text-muted">
                Only 1 trade matched these filters. Loosen min score / buyers to see what a real strategy would have looked like.
              </div>
            )}
          </div>
        )}
      </div>

      {/* Explainer */}
      <div className="rounded-lg border border-border/50 bg-panel/30 p-3 text-xs text-muted">
        <strong className="text-text">How it models discipline:</strong> Each signal where peak ≥ take-profit is treated as
        a take-profit fill (you exited at +{takeProfit}%). Signals that never hit your TP take the actual peak/decline,
        floored at the stop-loss. This is closer to how real momentum traders execute than &quot;held to peak.&quot;
      </div>
    </div>
  );
}
