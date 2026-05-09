"use client";

/**
 * One-click "share this signal on X" button. Opens twitter.com/intent/tweet
 * with a pre-composed message tailored to the signal kind (cluster /
 * stealth / bleed / graduation). The image attaches automatically because
 * Twitter scrapes our /api/og/signal/[id] OG image from the signal-page URL.
 */
type Props = {
  id: number;
  symbol: string;
  score: number;
  kind?: string | null;
  growthPct?: number | null;
  oldHolders?: number | null;
  newHolders?: number | null;
  buyerCount?: number;
};

export function ShareSignalButton({
  id,
  symbol,
  score,
  kind,
  growthPct,
  oldHolders,
  newHolders,
  buyerCount
}: Props) {
  const url = `https://smart-money-sol.vercel.app/signal/${id}`;

  let body: string;
  if (kind === "stealth") {
    const growth =
      typeof growthPct === "number" ? `+${growthPct.toFixed(1)}% in minutes` : "rising";
    body = `🦅 STEALTH ACCUMULATION on $${symbol}\n\nHolders ${oldHolders ?? "?"} → ${newHolders ?? "?"} (${growth}) while price stayed flat. The pattern price charts can't show.\n\nPowered by @birdeye_data Token Holder Chart API.`;
  } else if (kind === "bleed") {
    const drop = typeof growthPct === "number" ? `${growthPct.toFixed(1)}%` : "negative";
    body = `🩸 HOLDER BLEED on $${symbol}\n\nHolders ${oldHolders ?? "?"} → ${newHolders ?? "?"} (${drop}) while price still holds. Distribution warning before the chart confirms.\n\nPowered by @birdeye_data Token Holder Chart API.`;
  } else if (kind === "graduation") {
    body = `🎓 GRADUATED to Raydium: $${symbol}\n\nBonding curve closed. New DEX pool live. Caught via @birdeye_data the moment it migrated.`;
  } else {
    body = `🚨 SMART MONEY SIGNAL · $${symbol} (${Math.round(score)}/100)\n\n${
      buyerCount && buyerCount >= 2
        ? `${buyerCount} elite Solana wallets co-bought.`
        : `Top-PnL Solana wallet bought.`
    } Caught via @birdeye_data.`;
  }

  const intent = `https://twitter.com/intent/tweet?text=${encodeURIComponent(
    body
  )}&url=${encodeURIComponent(url)}`;

  return (
    <a
      href={intent}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-2 rounded-md border border-border bg-panel/60 px-3 py-1.5 text-xs font-medium text-muted hover:border-accent hover:text-text"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
        <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
      </svg>
      Share
    </a>
  );
}
