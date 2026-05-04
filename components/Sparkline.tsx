"use client";
import { LineChart, Line, ResponsiveContainer, YAxis } from "recharts";

export function Sparkline({ data, up }: { data: { c: number }[]; up: boolean }) {
  if (!data || data.length < 2) return <div className="h-10" />;
  return (
    <div className="h-10 w-full">
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 2, right: 0, left: 0, bottom: 2 }}>
          <YAxis hide domain={["auto", "auto"]} />
          <Line
            type="monotone"
            dataKey="c"
            stroke={up ? "#22c55e" : "#ef4444"}
            strokeWidth={1.5}
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
