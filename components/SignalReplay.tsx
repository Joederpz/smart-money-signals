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
  priceAtSignal
}: {
  candles: Candle[];
  signalTime: number;
  priceAtSignal: number | null;
}) {
  if (!candles.length) {
    // Most common case: token isn't on Birdeye yet (fresh pump.fun mint
    // pre-graduation). Birdeye starts indexing OHLCV once the token
    // migrates to a DEX (Raydium) with real liquidity.
    return (
      <div className="flex flex-col items-center gap-2 py-12 text-center">
        <div className="text-[10px] uppercase tracking-widest text-muted">Price chart pending</div>
        <div className="text-2xl font-semibold text-muted/80">—</div>
        <div className="max-w-sm text-xs text-muted">
          Token isn&apos;t indexed by Birdeye yet — typical for pre-graduation pump.fun mints.
          Price candles populate once the token migrates to a DEX with real liquidity (graduation event).
          Holder accumulation below is the leading indicator until then.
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
