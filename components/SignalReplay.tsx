"use client";
import {
  ComposedChart,
  Line,
  ReferenceLine,
  ReferenceDot,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  Area
} from "recharts";

type Candle = { unixTime: number; o: number; h: number; l: number; c: number; v: number };

export function SignalReplay({
  candles,
  signalTime,
  priceAtSignal,
  liquidity,
  marketCap
}: {
  candles: Candle[];
  signalTime: number;
  priceAtSignal: number | null;
  liquidity?: number | null;
  marketCap?: number | null;
}) {
  if (!candles.length) {
    // Distinguish "fresh pump.fun pre-graduation" from "graduated but Birdeye
    // OHLCV failed to return data". A token with real liquidity ($50K+) or
    // market cap ($500K+) is clearly post-graduation — empty candles there
    // means a temporary Birdeye API issue, not a pre-graduation state.
    const isLikelyGraduated =
      (liquidity != null && liquidity > 50000) ||
      (marketCap != null && marketCap > 500000);

    return (
      <div className="flex flex-col items-center gap-2 py-12 text-center">
        <div className="text-[10px] uppercase tracking-widest text-muted">Price chart pending</div>
        <div className="text-2xl font-semibold text-muted/80">—</div>
        <div className="max-w-sm text-xs text-muted">
          {isLikelyGraduated ? (
            <>
              Birdeye OHLCV temporarily unavailable for this token (rate limit or transient API issue).
              Live price data is still showing above — try refreshing in a minute, or check{" "}
              <span className="text-cyan-300">Dexscreener</span> button below for the chart.
            </>
          ) : (
            <>
              Token isn&apos;t indexed by Birdeye yet — typical for pre-graduation pump.fun mints.
              Price candles populate once the token migrates to a DEX with real liquidity (graduation event).
              Holder accumulation below is the leading indicator until then.
            </>
          )}
        </div>
      </div>
    );
  }
  const data = candles.map((c) => ({ t: c.unixTime * 1000, c: c.c }));

  return (
    <div className="h-80 w-full">
      <ResponsiveContainer>
        <ComposedChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="priceGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#7c5cff" stopOpacity={0.4} />
              <stop offset="100%" stopColor="#7c5cff" stopOpacity={0} />
            </linearGradient>
          </defs>
          <XAxis
            dataKey="t"
            tickFormatter={(v) => {
              const d = new Date(v);
              return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}h`;
            }}
            tick={{ fill: "#8a8a99", fontSize: 10 }}
            axisLine={{ stroke: "#22222e" }}
            tickLine={false}
          />
          <YAxis
            domain={["auto", "auto"]}
            tick={{ fill: "#8a8a99", fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v) => "$" + Number(v).toPrecision(3)}
            width={70}
          />
          <Tooltip
            contentStyle={{ background: "#11111a", border: "1px solid #22222e", borderRadius: 8, fontSize: 12 }}
            formatter={(v: any) => ["$" + Number(v).toPrecision(4), "Price"]}
            labelFormatter={(v: any) => new Date(v).toLocaleString()}
          />
          <Area type="monotone" dataKey="c" stroke="#7c5cff" strokeWidth={2} fill="url(#priceGrad)" />
          <ReferenceLine
            x={signalTime}
            stroke="#22d3ee"
            strokeDasharray="4 4"
            strokeWidth={2}
            label={{ value: "SIGNAL", fill: "#22d3ee", fontSize: 10, position: "top" }}
          />
          {priceAtSignal && (
            <ReferenceDot x={signalTime} y={priceAtSignal} r={6} fill="#22d3ee" stroke="#0a0a0f" strokeWidth={2} />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
