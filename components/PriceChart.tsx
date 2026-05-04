"use client";
import { LineChart, Line, ResponsiveContainer, Tooltip, YAxis, XAxis } from "recharts";

export function PriceChart({ data }: { data: { t: number; c: number }[] }) {
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <XAxis
            dataKey="t"
            tickFormatter={(v) => new Date(v).getHours() + "h"}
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
          <Line type="monotone" dataKey="c" stroke="#7c5cff" strokeWidth={2} dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
