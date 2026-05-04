/**
 * Wallet tier badge — derives a letter grade from rank.
 * Rank 1-5 → S, 6-15 → A, 16-30 → B, 31-60 → C, otherwise none.
 */
export function tierFromRank(rank: number | null | undefined): "S" | "A" | "B" | "C" | null {
  if (!rank) return null;
  if (rank <= 5) return "S";
  if (rank <= 15) return "A";
  if (rank <= 30) return "B";
  if (rank <= 60) return "C";
  return null;
}

const TIER_STYLES: Record<string, string> = {
  S: "bg-gradient-to-br from-amber to-red text-bg shadow-[0_0_20px_rgba(245,158,11,0.5)]",
  A: "bg-gradient-to-br from-accent to-accent2 text-bg",
  B: "bg-panel2 text-text border border-border",
  C: "bg-panel text-muted border border-border"
};

export function WalletTier({ rank, size = "sm" }: { rank: number | null | undefined; size?: "sm" | "md" | "lg" }) {
  const tier = tierFromRank(rank);
  if (!tier) return null;
  const sz = {
    sm: "h-5 w-5 text-[10px]",
    md: "h-7 w-7 text-xs",
    lg: "h-10 w-10 text-base"
  }[size];
  return (
    <span
      className={`inline-flex ${sz} items-center justify-center rounded-md font-bold ${TIER_STYLES[tier]}`}
      title={`Tier ${tier} · rank #${rank}`}
    >
      {tier}
    </span>
  );
}
