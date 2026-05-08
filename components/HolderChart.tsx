"use client";
import { LineChart, Line, ResponsiveContainer, Tooltip, YAxis, XAxis, ReferenceLine } from "recharts";

type Point = { t: number; holders: number; isThis?: boolean };

/**
 * Renders the holder-count trajectory across our recorded signals for a given
 * token. Each point is the holder count we captured at signal-detection time
 * (Phase 1 stores `meta.holderCount` on every persisted signal).
 *
 * The current signal is highlighted with a vertical reference line so the
 * viewer can see the holder context at the moment the alert fired.
 *
 * Built on Birdeye's `/defi/token_overview` `holder` field — the cheap
 * companion to their premium Token Holder Chart API.
 */
export function HolderChart({ data, signalAt }: { data: Point[]; signalAt?: number }) {
  if (!data.length) {
    return (
      <div className="flex h-64 items-center justify-center text-xs text-muted">
        No holder snapshots yet — collected when this token re-fires a signal.
      </div>
    );
  }
  const min = Math.min(...data.map((d) => d.holders));
  const max = Math.max(...data.map((d) => d.holders));
  const yPad = Math.max(1, Math.round((max - min) * 0.1));

  return (
    <div className="h-64 w-full">
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <XAxis
            dataKey="t"
            tickFormatter={(v) => {
              const d = new Date(v);
              const now = Date.now();
              const dayMs = 24 * 60 * 60 * 1000;
              if (now - v < dayMs) return d.getHours() + "h";
              return `${d.getMonth() + 1}/${d.getDate()}`;
            }}
            tick={{ fill: "#8a8a99", fontSize: 10 }}
            axisLine={{ stroke: "#22222e" }}
            tickLine={false}
          />
          <YAxis
            domain={[Math.max(0, min - yPad), max + yPad]}
            tick={{ fill: "#8a8a99", fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v) => Number(v).toLocaleString()}
            width={70}
          />
          <Tooltip
            contentStyle={{ background: "#11111a", border: "1px solid #22222e", borderRadius: 8, fontSize: 12 }}
            formatter={(v: any) => [Number(v).toLocaleString(), "Holders"]}
            labelFormatter={(v: any) => new Date(v).toLocaleString()}
          />
          {signalAt && (
            <ReferenceLine
              x={signalAt}
              stroke="#10b981"
              strokeDasharray="4 4"
              strokeWidth={1.5}
              label={{ value: "this signal", position: "top", fill: "#10b981", fontSize: 10 }}
            />
          )}
          <Line
            type="monotone"
            dataKey="holders"
            stroke="#22d3ee"
            strokeWidth={2}
            dot={{ r: 3, fill: "#22d3ee" }}
            activeDot={{ r: 5 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
