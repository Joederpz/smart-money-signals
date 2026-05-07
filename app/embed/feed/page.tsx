/**
 * Embeddable signal feed widget. Designed for iframes — no nav, no footer,
 * transparent-friendly, compact. Other crypto sites can drop this in.
 *
 * Usage:
 *   <iframe src="https://smart-money-sol.vercel.app/embed/feed?theme=dark"
 *           width="380" height="500" frameborder="0"></iframe>
 */
import { publicClient } from "@/lib/db";
import { formatDistanceToNow } from "date-fns";

export const revalidate = 30;

async function getSignals() {
  const sb = publicClient();
  if (!sb) return [];
  const { data } = await sb
    .from("signals")
    .select("id, token_address, token_symbol, score, buyer_count, combined_volume_usd, detected_at, pnl_pct, peak_pct, kind")
    .eq("kind", "buy")
    .gte("score", 30)
    .order("detected_at", { ascending: false })
    .limit(8);
  return data || [];
}

export default async function EmbedFeed({ searchParams }: { searchParams: Promise<{ theme?: string }> }) {
  const { theme } = await searchParams;
  const signals = await getSignals();
  const dark = theme !== "light";

  const bg = dark ? "#0a0a0f" : "#ffffff";
  const panel = dark ? "#11111a" : "#f7f7fa";
  const border = dark ? "#22222e" : "#e7e7ee";
  const text = dark ? "#e7e7ee" : "#0a0a0f";
  const muted = dark ? "#8a8a99" : "#6b7280";

  return (
    <html style={{ background: bg }}>
      <body style={{ margin: 0, fontFamily: "system-ui, sans-serif", color: text, background: bg }}>
        <div style={{ padding: 12 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 10,
              paddingBottom: 8,
              borderBottom: `1px solid ${border}`
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <div
                style={{
                  width: 14,
                  height: 14,
                  borderRadius: 4,
                  background: "linear-gradient(135deg, #7c5cff, #22d3ee)"
                }}
              />
              <span style={{ fontSize: 13, fontWeight: 600 }}>Smart Money Signals</span>
            </div>
            <span style={{ fontSize: 10, color: muted, textTransform: "uppercase", letterSpacing: 1 }}>
              live · birdeye
            </span>
          </div>

          {signals.length === 0 && (
            <div style={{ padding: 24, textAlign: "center", color: muted, fontSize: 12 }}>
              No signals yet
            </div>
          )}

          {signals.map((s: any) => (
            <a
              key={s.id}
              href={`https://smart-money-sol.vercel.app/token/${s.token_address}`}
              target="_blank"
              style={{
                display: "block",
                padding: 10,
                marginBottom: 6,
                borderRadius: 8,
                border: `1px solid ${border}`,
                background: panel,
                textDecoration: "none",
                color: "inherit"
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>${s.token_symbol || s.token_address.slice(0, 6)}</div>
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 700,
                    color: s.score >= 70 ? "#22c55e" : s.score >= 40 ? "#22d3ee" : muted,
                    fontFamily: "ui-monospace, monospace"
                  }}
                >
                  {Math.round(s.score)}
                </div>
              </div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  marginTop: 4,
                  fontSize: 11,
                  color: muted
                }}
              >
                <span>
                  {s.buyer_count} buyers · ${Math.round(s.combined_volume_usd || 0).toLocaleString()}
                </span>
                <span>{formatDistanceToNow(new Date(s.detected_at))} ago</span>
              </div>
              <div
                style={{
                  marginTop: 4,
                  fontSize: 11,
                  fontFamily: "ui-monospace, monospace",
                  display: "flex",
                  gap: 8,
                  alignItems: "center"
                }}
              >
                {s.peak_pct != null && s.peak_pct > 5 && (
                  <span
                    style={{
                      color: "#22c55e",
                      background: "rgba(34, 197, 94, 0.1)",
                      borderRadius: 4,
                      padding: "1px 6px",
                      fontWeight: 600
                    }}
                  >
                    🏔 +{s.peak_pct.toFixed(0)}% peak
                  </span>
                )}
                {s.pnl_pct != null && (
                  <span style={{ color: s.pnl_pct >= 0 ? "#22c55e" : "#ef4444" }}>
                    {s.pnl_pct >= 0 ? "+" : ""}{s.pnl_pct.toFixed(1)}% now
                  </span>
                )}
              </div>
            </a>
          ))}

          <div style={{ textAlign: "center", marginTop: 8, fontSize: 10, color: muted }}>
            <a href="https://smart-money-sol.vercel.app" target="_blank" style={{ color: muted }}>
              smart-money-sol.vercel.app →
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
