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
        No holder data — token isn&apos;t indexed by Birdeye.
      </div>
    );
  }
  // With only 1 data point, Recharts draws a flat line that looks broken.
  // Render the single reading as a stat card with explainer instead.
  if (data.length === 1) {
    const p = data[0];
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2 text-center">
        <div className="text-[10px] uppercase tracking-widest text-muted">First holder reading</div>
        <div className="text-4xl font-bold text-cyan-300">{p.holders.toLocaleString()}</div>
        <div className="text-xs text-muted">
          Captured {Math.round((Date.now() - p.t) / 60000)} min ago
        </div>
        <div className="mt-2 max-w-xs text-[11px] text-muted">
          More chart points appear as <code>refresh-pool</code> cron snapshots roll in (every 30 min).
        </div>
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
