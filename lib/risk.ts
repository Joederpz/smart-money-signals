/**
 * Token risk score from public on-chain data.
 *
 * Calibrated for Solana memecoins — thresholds are tighter than
 * you'd use for blue-chip tokens.
 *
 * Inputs (from Birdeye token meta + holder data):
 *  - liquidity (USD)
 *  - top-10 holder concentration (%)
 *  - 24h trading volume
 *  - marketCap (USD)
 *
 * Output: { score: 0-100, tier: 'safe' | 'caution' | 'risky' | 'rug' }
 *
 * Lower score = safer. Tiers:
 *   ≤ 20  safe
 *   ≤ 45  caution
 *   ≤ 70  risky
 *    > 70 rug-tier
 *
 * Key design decisions:
 * - null topHolderPct is treated as UNKNOWN = moderate penalty (not assumed safe)
 * - Memecoin liquidity < $100k is thin; < $25k is dangerous
 * - Top-10 holding >50% is concentrated for a memecoin
 */
export type RiskInputs = {
  liquidity?: number | null;
  topHolderPct?: number | null;
  v24hUSD?: number | null;
  marketCap?: number | null;
};

export type RiskAssessment = {
  score: number;
  tier: "safe" | "caution" | "risky" | "rug";
  reasons: string[];
};

export function assessRisk(x: RiskInputs): RiskAssessment {
  let score = 0;
  const reasons: string[] = [];

  // ── Liquidity ──────────────────────────────────────────────────────────────
  const liq = x.liquidity ?? 0;
  if (liq < 5_000) {
    score += 55;
    reasons.push("Liquidity < $5k — exit risk");
  } else if (liq < 25_000) {
    score += 35;
    reasons.push(`Thin liq ($${Math.round(liq / 1000)}k)`);
  } else if (liq < 100_000) {
    score += 15;
    reasons.push(`Low liq ($${Math.round(liq / 1000)}k)`);
  } else if (liq < 500_000) {
    // moderate — no penalty
    reasons.push(`Liq $${Math.round(liq / 1000)}k`);
  } else {
    reasons.push(`Deep liq ($${(liq / 1_000_000).toFixed(1)}M)`);
  }

  // ── Top-10 holder concentration ────────────────────────────────────────────
  const topKnown = x.topHolderPct != null;
  const top = x.topHolderPct ?? 0;

  if (!topKnown) {
    // Unknown concentration — treat conservatively
    score += 12;
    reasons.push("Holder data unavailable");
  } else if (top >= 80) {
    score += 40;
    reasons.push(`Top 10 hold ${top.toFixed(0)}% — very concentrated`);
  } else if (top >= 60) {
    score += 25;
    reasons.push(`Top 10 hold ${top.toFixed(0)}% — concentrated`);
  } else if (top >= 45) {
    score += 12;
    reasons.push(`Top 10 hold ${top.toFixed(0)}%`);
  } else if (top > 0 && top < 35) {
    reasons.push(`Distributed (top 10: ${top.toFixed(0)}%)`);
  }

  // ── 24h volume ─────────────────────────────────────────────────────────────
  const vol = x.v24hUSD ?? 0;
  if (vol === 0) {
    score += 15;
    reasons.push("No 24h volume");
  } else if (vol < 5_000) {
    score += 8;
    reasons.push("Very low 24h vol");
  }

  // ── Market cap ─────────────────────────────────────────────────────────────
  const mcap = x.marketCap ?? 0;
  if (mcap > 0 && mcap < 50_000) {
    score += 10;
    reasons.push(`Micro-cap ($${Math.round(mcap / 1000)}k)`);
  }

  score = Math.min(100, score);
  const tier: RiskAssessment["tier"] =
    score <= 20 ? "safe" : score <= 45 ? "caution" : score <= 70 ? "risky" : "rug";

  return { score, tier, reasons };
}

export function tierColor(tier: RiskAssessment["tier"]): string {
  return {
    safe: "text-green",
    caution: "text-amber",
    risky: "text-orange-400",
    rug: "text-red"
  }[tier];
}

export function tierLabel(tier: RiskAssessment["tier"]): string {
  return {
    safe: "LOW RISK",
    caution: "CAUTION",
    risky: "RISKY",
    rug: "🚩 HIGH RISK"
  }[tier];
}

export function tierEmoji(tier: RiskAssessment["tier"]): string {
  return {
    safe: "✅",
    caution: "⚠️",
    risky: "🔶",
    rug: "🚨"
  }[tier];
}
