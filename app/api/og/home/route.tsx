/**
 * 1200×630 OG image for the home page — what shows when the URL is
 * shared on X/Telegram/Discord. Pulls live stats from the DB.
 */
import { ImageResponse } from "next/og";
import { publicClient } from "@/lib/db";

export const runtime = "edge";
export const revalidate = 60; // refresh OG image every 60s — keeps stats fresh during active contest tweeting

const W = 1200;
const H = 630;

export async function GET() {
  let walletCount = 494;
  let signals7d = 0;
  let hitRate: number | null = null;
  let bestPeak: number | null = null;
  let bestSymbol: string | null = null;

  try {
    const sb = publicClient();
    if (sb) {
      const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const [{ count }, { data: sigs }] = await Promise.all([
        sb.from("wallets").select("*", { count: "exact", head: true }),
        sb
          .from("signals")
          .select("token_symbol, score, peak_pct, pnl_pct, kind, meta")
          .gte("detected_at", since)
      ]);
      walletCount = count || 494;
      // Combine cluster (peak_pct) + stealth (DexScreener priceChange24h fallback)
      const buys = (sigs || []).filter((s: any) => (s.kind || "buy") === "buy" && (s.score || 0) >= 30);
      const stealth = (sigs || []).filter((s: any) => s.kind === "stealth");
      type Tracked = { sym: string | null; ret: number };
      const tracked: Tracked[] = [];
      for (const s of buys as any[]) {
        const ret = s.peak_pct ?? s.pnl_pct ?? null;
        if (ret != null) tracked.push({ sym: s.token_symbol, ret });
      }
      for (const s of stealth as any[]) {
        const ret = s.peak_pct ?? s.pnl_pct ?? s.meta?.priceChange24h ?? null;
        if (ret != null) tracked.push({ sym: s.token_symbol, ret });
      }
      signals7d = tracked.length;
      const wins = tracked.filter((t) => t.ret > 0).length;
      hitRate = tracked.length ? Math.round((wins / tracked.length) * 100) : null;
      const best = tracked.reduce<Tracked | null>(
        (b, t) => (b == null || t.ret > b.ret ? t : b),
        null
      );
      if (best) {
        bestPeak = best.ret;
        bestSymbol = best.sym;
      }
    }
  } catch {}

  return new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: "100%",
          height: "100%",
          background: "linear-gradient(135deg, #0a0a0f 0%, #11111a 60%, #1a1330 100%)",
          color: "#e7e7ee",
          padding: 72,
          fontFamily: "system-ui"
        }}
      >
        {/* Top: branding + Birdeye attribution */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div
              style={{
                display: "flex",
                width: 56,
                height: 56,
                borderRadius: 12,
                background: "linear-gradient(135deg, #7c5cff, #22d3ee)",
                boxShadow: "0 0 30px rgba(124, 92, 255, 0.5)"
              }}
            />
            <div style={{ display: "flex", flexDirection: "column" }}>
              <span style={{ fontSize: 32, fontWeight: 700, letterSpacing: -0.5 }}>Smart Money Signals</span>
              <span style={{ fontSize: 16, color: "#8a8a99", marginTop: 2 }}>Real-time alpha · Solana</span>
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "8px 16px",
                borderRadius: 999,
                border: "1px solid rgba(34, 211, 238, 0.3)",
                background: "rgba(34, 211, 238, 0.1)",
                fontSize: 18,
                color: "#22d3ee"
              }}
            >
              🦅 Built on Birdeye
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "6px 14px",
                borderRadius: 999,
                border: "1px solid rgba(34, 211, 238, 0.5)",
                background: "rgba(34, 211, 238, 0.18)",
                fontSize: 15,
                fontWeight: 600,
                color: "#67e8f9"
              }}
            >
              NEW · Stealth Accumulation Detector
            </div>
          </div>
        </div>

        {/* Middle: hero hit rate */}
        <div style={{ display: "flex", flexDirection: "column", marginTop: 56 }}>
          <span
            style={{
              fontSize: 132,
              fontWeight: 800,
              lineHeight: 1,
              background: "linear-gradient(90deg, #22c55e, #22d3ee, #7c5cff)",
              backgroundClip: "text",
              color: "transparent",
              letterSpacing: -3
            }}
          >
            {hitRate ?? "—"}%
          </span>
          <span style={{ fontSize: 36, marginTop: 12, color: "#e7e7ee", fontWeight: 600 }}>
            of signals went green
          </span>
          <span style={{ fontSize: 22, marginTop: 8, color: "#8a8a99" }}>
            {signals7d} quality signals · last 7 days · best {bestPeak != null ? `+${Math.round(bestPeak)}%` : "—"}
            {bestSymbol ? ` on $${bestSymbol}` : ""}
          </span>
          <span style={{ fontSize: 18, marginTop: 6, color: "#67e8f9" }}>
            Cluster · Elite · Stealth — three signal types, one Telegram bot
          </span>
        </div>

        {/* Bottom: stat strip */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            marginTop: "auto",
            paddingTop: 32,
            borderTop: "1px solid rgba(231, 231, 238, 0.1)"
          }}
        >
          <Stat value={walletCount.toLocaleString()} label="Wallets tracked" />
          <Stat value="13" label="Birdeye endpoints" />
          <Stat value={signals7d.toString()} label="Signals · 7d" />
          <Stat
            value={bestPeak != null ? `+${Math.round(bestPeak)}%` : "—"}
            label={bestSymbol ? `Best peak · $${bestSymbol}` : "Best peak caught"}
            color="#22c55e"
          />
        </div>
      </div>
    ),
    { width: W, height: H }
  );
}

function Stat({ value, label, color }: { value: string; label: string; color?: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <span style={{ fontSize: 36, fontWeight: 700, color: color || "#e7e7ee", lineHeight: 1 }}>{value}</span>
      <span style={{ fontSize: 14, color: "#8a8a99", marginTop: 6, textTransform: "uppercase", letterSpacing: 1 }}>
        {label}
      </span>
    </div>
  );
}
