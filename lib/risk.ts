/**
 * Token risk score from public on-chain data.
 *
 * Inputs (all from Birdeye token meta):
 *  - liquidity (USD)
 *  - top-10 holder concentration (%)
 *  - 24h trading volume
 *
 * Output: { score: 0-100, tier: 'safe' | 'caution' | 'risky' | 'rug' }
 *
 * Lower score = safer. Tiers chosen empirically:
 *   ≤ 25  safe
 *   ≤ 50  caution
 *   ≤ 75  risky
 *    > 75 rug-tier
 */
export type RiskInputs = {
  liquidity?: number | null;
  topHolderPct?: number | null;
  v24hUSD?: number | null;
};

export type RiskAssessment = {
  score: number;
  tier: "safe" | "caution" | "risky" | "rug";
  reasons: string[];
};

export function assessRisk(x: RiskInputs): RiskAssessment {
  let score = 0;
  const reasons: string[] = [];

  // Liquidity (lower = riskier)
  const liq = x.liquidity ?? 0;
  if (liq < 1_000) {
    score += 50;
    reasons.push("Liquidity < $1k");
  } else if (liq < 10_000) {
    score += 30;
    reasons.push("Liquidity < $10k");
  } else if (liq < 50_000) {
    score += 15;
    reasons.push("Thin liquidity");
  } else if (liq >= 250_000) {
    reasons.push("Deep liquidity");
  }

  // Top-10 holder concentration
  const top = x.topHolderPct ?? 0;
  if (top >= 90) {
    score += 35;
    reasons.push("Top 10 hold ≥90%");
  } else if (top >= 70) {
    score += 20;
    reasons.push("Top 10 hold ≥70%");
  } else if (top >= 50) {
    score += 10;
    reasons.push("Concentrated holders");
  } else if (top > 0 && top < 35) {
    reasons.push("Decentralized holders");
  }

  // 24h volume (zero is suspicious)
  const vol = x.v24hUSD ?? 0;
  if (vol === 0) {
    score += 15;
    reasons.push("No 24h volume");
  } else if (vol < 1_000) {
    score += 10;
    reasons.push("Low trading activity");
  }

  score = Math.min(100, score);
  const tier: RiskAssessment["tier"] =
    score <= 25 ? "safe" : score <= 50 ? "caution" : score <= 75 ? "risky" : "rug";

  return { score, tier, reasons };
}

export function tierColor(tier: RiskAssessment["tier"]): string {
  return {
    safe: "text-green",
    caution: "text-amber",
    risky: "text-amber",
    rug: "text-red"
  }[tier];
}

export function tierLabel(tier: RiskAssessment["tier"]): string {
  return {
    safe: "SAFE",
    caution: "CAUTION",
    risky: "RISKY",
    rug: "🚩 RUG-TIER"
  }[tier];
}
