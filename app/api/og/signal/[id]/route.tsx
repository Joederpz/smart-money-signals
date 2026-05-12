/**
 * Generates a 1200x630 PNG of a signal for sharing on X.
 * Note: every div needs explicit `display: 'flex'` (Satori requirement).
 */
import { ImageResponse } from "next/og";
import { publicClient } from "@/lib/db";

const W = 1200;
const H = 630;

function fmtUSD(n: number | null | undefined) {
  if (!n) return "—";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}k`;
  return `$${n.toFixed(0)}`;
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let s: any = null;
  try {
    const sb = publicClient();
    if (sb) {
      const { data } = await sb.from("signals").select("*").eq("id", parseInt(id)).single();
      s = data;
    }
  } catch {}

  const sym = s?.token_symbol || s?.token_address?.slice(0, 6) || "TOKEN";
  const score = Math.round(s?.score || 0);
  const buyers = s?.buyer_count || 0;
  const vol = fmtUSD(s?.combined_volume_usd);
  const liq = fmtUSD(s?.meta?.liquidity);
  const mcap = fmtUSD(s?.meta?.marketCap);
  const pnl = s?.pnl_pct as number | null;
  const peakPct = s?.peak_pct as number | null;
  const isStealth = s?.kind === "stealth";
  const isGraduation = s?.kind === "graduation";
  const isBleed = s?.kind === "bleed";
  const stealthGrowth = s?.meta?.stealthGrowthPct as number | undefined;
  const stealthOldH = s?.meta?.stealthOldHolders as number | undefined;
  const stealthNewH = s?.meta?.stealthCurrentHolders as number | undefined;
  // Distinctive accents per kind so they stand out on social shares.
  const scoreColor = isBleed
    ? "#ef4444" // red
    : isGraduation
      ? "#a855f7" // purple
      : isStealth
        ? "#22d3ee" // cyan
        : score >= 80
          ? "#22c55e"
          : score >= 60
            ? "#f59e0b"
            : "#22d3ee";
  const tierLabel = isBleed
    ? "🩸 BLEED"
    : isGraduation
      ? "🎓 GRADUATED"
      : isStealth
        ? "🦅 STEALTH"
        : score >= 80
          ? "CONVICTION"
          : score >= 60
            ? "STRONG"
            : score >= 40
              ? "MONITOR"
              : "WATCH";
  const headerLabel = isBleed
    ? "· DISTRIBUTION WARNING"
    : isGraduation
      ? "· PUMP.FUN → RAYDIUM"
      : isStealth
        ? "· HOLDER ACCUMULATION"
        : "· SMART MONEY SIGNAL";

  return new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: "100%",
          height: "100%",
          background: "#0a0a0f",
          color: "#e7e7ee",
          padding: 64,
          fontFamily: "system-ui"
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div
            style={{
              display: "flex",
              width: 32,
              height: 32,
              borderRadius: 8,
              background: "#7c5cff"
            }}
          />
          <div style={{ display: "flex", fontSize: 22, fontWeight: 600 }}>Smart Money Signals</div>
          <div
            style={{
              display: "flex",
              padding: "4px 12px",
              marginLeft: 12,
              borderRadius: 999,
              border: "1px solid #22222e",
              fontSize: 13,
              color: "#8a8a99"
            }}
          >
            BIRDEYE API
          </div>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            marginTop: 50
          }}
        >
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14 }}>
              <div
                style={{
                  display: "flex",
                  padding: "4px 14px",
                  borderRadius: 999,
                  border: `1.5px solid ${scoreColor}`,
                  background: `${scoreColor}15`,
                  fontSize: 18,
                  fontWeight: 700,
                  color: scoreColor,
                  letterSpacing: 1
                }}
              >
                {tierLabel}
              </div>
              <div style={{ display: "flex", fontSize: 22, color: "#8a8a99" }}>
                {headerLabel}
              </div>
            </div>
            <div
              style={{
                display: "flex",
                fontSize: 110,
                fontWeight: 800,
                color: "#ffffff",
                lineHeight: 1
              }}
            >
              ${sym}
            </div>
            {peakPct != null && peakPct > 5 && (
              <div
                style={{
                  display: "flex",
                  marginTop: 14,
                  fontSize: 28,
                  fontWeight: 700,
                  color: "#22c55e"
                }}
              >
                🏔 +{Math.round(peakPct)}% peak after signal
              </div>
            )}
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              width: 200,
              height: 200,
              borderRadius: 24,
              border: `3px solid ${scoreColor}`,
              background: "#11111a"
            }}
          >
            <div style={{ display: "flex", fontSize: 90, fontWeight: 800, color: scoreColor }}>
              {score}
            </div>
            <div style={{ display: "flex", fontSize: 16, color: "#8a8a99", letterSpacing: 2 }}>
              SCORE
            </div>
          </div>
        </div>

        {/* Stat row — explicit width per child. Satori in next/og does NOT
            reliably grow flex children with flexGrow/basis alone; the four
            cards collapse onto each other unless we set a width.
            Parent content width = 1200 (W) - 64*2 (padding) = 1072.
            Minus 3 gaps × 20 = 60 → 1012 / 4 = 253 each. */}
        <div style={{ display: "flex", gap: 20, marginTop: 60, width: "100%" }}>
          {isBleed ? (
            <>
              <Stat
                label="HOLDERS"
                value={
                  stealthOldH != null && stealthNewH != null
                    ? `${stealthOldH.toLocaleString()} → ${stealthNewH.toLocaleString()}`
                    : "—"
                }
              />
              <Stat
                label="DROP"
                value={stealthGrowth != null ? `${stealthGrowth.toFixed(1)}%` : "—"}
                color="#ef4444"
              />
              <Stat label="LIQUIDITY" value={liq} />
              <Stat label="MARKET CAP" value={mcap} />
            </>
          ) : isGraduation ? (
            <>
              <Stat label="LIQUIDITY" value={liq} color="#a855f7" />
              <Stat label="MARKET CAP" value={mcap} />
              <Stat label="VOLUME 24H" value={vol} />
              <Stat label="STATUS" value="LIVE ON RAY" color="#22c55e" />
            </>
          ) : isStealth ? (
            <>
              <Stat
                label="HOLDERS"
                value={
                  stealthOldH != null && stealthNewH != null
                    ? `${stealthOldH.toLocaleString()} → ${stealthNewH.toLocaleString()}`
                    : "—"
                }
              />
              <Stat
                label="GROWTH"
                value={stealthGrowth != null ? `+${stealthGrowth.toFixed(1)}%` : "—"}
                color="#22d3ee"
              />
              <Stat label="LIQUIDITY" value={liq} />
              <Stat label="MARKET CAP" value={mcap} />
            </>
          ) : (
            <>
              <Stat label="BUYERS" value={`${buyers}`} />
              <Stat label="VOLUME" value={vol} />
              <Stat label="LIQUIDITY" value={liq} />
              {pnl != null && (
                <Stat
                  label="PnL"
                  value={`${pnl > 0 ? "+" : ""}${pnl.toFixed(1)}%`}
                  color={pnl > 0 ? "#22c55e" : pnl < 0 ? "#ef4444" : undefined}
                />
              )}
            </>
          )}
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginTop: "auto",
            color: "#8a8a99",
            fontSize: 18
          }}
        >
          <div style={{ display: "flex" }}>
            {isBleed
              ? `Holders distributing while price holds · the inverse pattern · @birdeye_data Holder Chart API`
              : isGraduation
                ? `Bonding curve closed · 85 SOL moved to Raydium · powered by @birdeye_data`
                : isStealth
                  ? `Holders accumulating quietly while price stays flat · @birdeye_data Holder Chart API`
                  : `${buyers} top-PnL Solana wallets accumulated · powered by @birdeye_data`}
          </div>
          <div style={{ display: "flex", color: "#22d3ee" }}>smart-money-sol.vercel.app</div>
        </div>
      </div>
    ),
    { width: W, height: H }
  );
}

function Stat({
  label,
  value,
  color
}: {
  label: string;
  value: string;
  color?: string;
}) {
  // Satori (next/og) needs an explicit width — flexGrow + flexBasis:0 alone
  // collapses children onto each other. Hard-coded for the OG image
  // dimensions: parent flex row is 1072px wide (1200 - 2×64 padding),
  // 4 cards × 253px + 3 gaps × 20px = 1072.
  const valueFontSize = value.length > 12 ? 28 : value.length > 8 ? 36 : 46;
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: 253,
        padding: 20,
        background: "#11111a",
        border: "1px solid #22222e",
        borderRadius: 16,
        overflow: "hidden"
      }}
    >
      <div style={{ display: "flex", fontSize: 14, color: "#8a8a99", letterSpacing: 1.5 }}>
        {label}
      </div>
      <div
        style={{
          display: "flex",
          fontSize: valueFontSize,
          fontWeight: 700,
          marginTop: 4,
          color: color || "#e7e7ee",
          whiteSpace: "nowrap"
        }}
      >
        {value}
      </div>
    </div>
  );
}
