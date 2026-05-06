"use client";

type Point = { t: number; equity: number; symbol: string; pnl: number };

export function EquityCurve({ points }: { points: Point[] }) {
  if (!points.length) {
    return (
      <div className="rounded-lg border border-border bg-panel2 p-8 text-center text-sm text-muted">
        Equity curve will appear once signals have tracked PnL.
      </div>
    );
  }

  const W = 800;
  const H = 240;
  const PAD = 32;

  const xs = points.map((p) => p.t);
  const ys = points.map((p) => p.equity);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(1, ...ys);
  const yMax = Math.max(1, ...ys);

  const sx = (t: number) => PAD + ((t - xMin) / Math.max(1, xMax - xMin)) * (W - 2 * PAD);
  const sy = (e: number) => H - PAD - ((e - yMin) / Math.max(0.0001, yMax - yMin)) * (H - 2 * PAD);

  // Build SVG path
  let path = `M ${sx(points[0].t)} ${sy(points[0].equity)}`;
  for (let i = 1; i < points.length; i++) {
    path += ` L ${sx(points[i].t)} ${sy(points[i].equity)}`;
  }

  const finalEquity = points[points.length - 1].equity;
  const totalReturn = (finalEquity - 1) * 100;
  const isUp = totalReturn >= 0;
  const lineColor = isUp ? "#22c55e" : "#ef4444";
  const fillId = isUp ? "eqGreen" : "eqRed";

  // Area under curve down to y=1 (breakeven)
  const breakY = sy(1);
  let area = `M ${sx(points[0].t)} ${breakY} L ${sx(points[0].t)} ${sy(points[0].equity)}`;
  for (let i = 1; i < points.length; i++) {
    area += ` L ${sx(points[i].t)} ${sy(points[i].equity)}`;
  }
  area += ` L ${sx(points[points.length - 1].t)} ${breakY} Z`;

  return (
    <div className="relative">
      <div className="mb-3 flex items-baseline gap-3">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted">Final equity</div>
          <div className={`font-mono text-3xl font-bold ${isUp ? "text-green" : "text-red"}`}>
            ${finalEquity.toFixed(3)}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted">Total return</div>
          <div className={`font-mono text-2xl font-bold ${isUp ? "text-green" : "text-red"}`}>
            {totalReturn > 0 ? "+" : ""}{totalReturn.toFixed(1)}%
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted">Trades</div>
          <div className="font-mono text-2xl font-bold">{points.length}</div>
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ maxHeight: 280 }}>
        <defs>
          <linearGradient id={fillId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor={lineColor} stopOpacity="0.3" />
            <stop offset="100%" stopColor={lineColor} stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Breakeven line */}
        <line x1={PAD} x2={W - PAD} y1={breakY} y2={breakY} stroke="#444" strokeDasharray="3 3" strokeWidth="1" opacity="0.5" />
        <text x={W - PAD - 4} y={breakY - 4} fontSize="10" fill="#888" textAnchor="end">$1.00</text>

        {/* Area under curve */}
        <path d={area} fill={`url(#${fillId})`} />
        {/* Line */}
        <path d={path} fill="none" stroke={lineColor} strokeWidth="2" />

        {/* Endpoint dot */}
        <circle cx={sx(points[points.length - 1].t)} cy={sy(points[points.length - 1].equity)} r="4" fill={lineColor} />

        {/* Y axis labels */}
        <text x={4} y={PAD + 4} fontSize="10" fill="#888">${yMax.toFixed(2)}</text>
        <text x={4} y={H - PAD + 4} fontSize="10" fill="#888">${yMin.toFixed(2)}</text>
      </svg>
    </div>
  );
}
