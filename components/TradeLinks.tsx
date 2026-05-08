/**
 * One-click trade deep links for Solana memecoin bots / aggregators.
 * No referrals — just plain affiliate-free links so users land on whichever
 * tool they prefer.
 */
"use client";

type Tool = {
  name: string;
  short: string;
  url: (addr: string) => string;
};

// Ordered by popularity / pre-graduation compatibility.
// Axiom + Photon + BullX handle bonding curves; Jupiter/Raydium for DEX-listed.
const TOOLS: Tool[] = [
  {
    name: "Axiom",
    short: "AX",
    url: (a) => `https://axiom.trade/meme/${a}`
  },
  {
    name: "Photon",
    short: "PH",
    url: (a) => `https://photon-sol.tinyastro.io/en/lp/${a}`
  },
  {
    name: "BullX",
    short: "BX",
    url: (a) => `https://bullx.io/terminal?chainId=1399811149&address=${a}`
  },
  {
    name: "Pump.fun",
    short: "PF",
    url: (a) => `https://pump.fun/coin/${a}`
  },
  {
    name: "Trojan",
    short: "TR",
    url: (a) => `https://t.me/solana_trojanbot?start=${a}`
  },
  {
    name: "Jupiter",
    short: "JUP",
    url: (a) => `https://jup.ag/swap?sell=So11111111111111111111111111111111111111112&buy=${a}`
  },
  {
    name: "Raydium",
    short: "RAY",
    url: (a) => `https://raydium.io/swap/?inputMint=sol&outputMint=${a}`
  },
  {
    name: "Maestro",
    short: "MA",
    url: (a) => `https://t.me/maestro?start=${a}`
  },
  {
    name: "BonkBot",
    short: "BB",
    url: (a) => `https://t.me/bonkbot_bot?start=ref_${a}`
  }
];

export function PrimaryBuyButton({ tokenAddress, symbol }: { tokenAddress: string; symbol?: string | null }) {
  // Reject address-slice fallback symbols (e.g. "2tXp" for an address starting "2tXpgu...")
  // — show a generic label rather than leaking the broken pattern into the CTA.
  const isAddressSlice =
    !!symbol && tokenAddress.toLowerCase().startsWith(symbol.toLowerCase()) && symbol.length <= 8;
  const cleanSym = symbol && !isAddressSlice ? symbol : null;
  const sym = cleanSym ? `$${cleanSym}` : "this token";
  const isPump = tokenAddress.toLowerCase().endsWith("pump");
  // pump tokens: Pump.fun is always indexed → primary; Axiom secondary (also indexes bonding curves)
  // non-pump tokens: Jupiter is universally reliable → primary; Axiom secondary (may 404 if not yet indexed)
  const primary = isPump
    ? { label: "🚀 Pump.fun", url: `https://pump.fun/coin/${tokenAddress}` }
    : { label: "⚡ Jupiter", url: `https://jup.ag/swap?sell=So11111111111111111111111111111111111111112&buy=${tokenAddress}` };
  const secondary = isPump
    ? { label: "⚡ Axiom", url: `https://axiom.trade/meme/${tokenAddress}` }
    : { label: "⚡ Axiom", url: `https://axiom.trade/meme/${tokenAddress}` };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <a
        href={primary.url}
        target="_blank"
        rel="noreferrer"
        onClick={(e) => e.stopPropagation()}
        className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-green to-accent2 px-4 py-2 text-sm font-bold text-bg hover:opacity-90"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
          <path d="M5 12l4-4v3h10v2H9v3z" transform="rotate(-90 12 12)" />
        </svg>
        Buy {sym} · {primary.label}
      </a>
      <a
        href={secondary.url}
        target="_blank"
        rel="noreferrer"
        onClick={(e) => e.stopPropagation()}
        className="inline-flex items-center gap-2 rounded-lg border border-border bg-panel/50 px-3 py-2 text-sm font-medium hover:border-accent hover:bg-panel2"
      >
        {secondary.label}
      </a>
    </div>
  );
}

export function TradeLinks({ tokenAddress, compact }: { tokenAddress: string; compact?: boolean }) {
  // Axiom + Jupiter + Pump.fun already appear as primary/secondary CTAs above;
  // hide them from the secondary chip row to avoid duplicate buttons.
  const secondaryTools = TOOLS.filter(
    (t) => t.name !== "Axiom" && t.name !== "Jupiter" && t.name !== "Pump.fun"
  );
  if (compact) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {secondaryTools.map((t) => (
          <a
            key={t.name}
            href={t.url(tokenAddress)}
            target="_blank"
            rel="noreferrer"
            title={`Trade on ${t.name}`}
            className="inline-flex h-7 items-center justify-center rounded-md border border-border bg-panel/50 px-2 text-[10px] font-mono text-muted hover:border-accent hover:text-text"
            onClick={(e) => e.stopPropagation()}
          >
            {t.short}
          </a>
        ))}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {secondaryTools.map((t) => (
        <a
          key={t.name}
          href={t.url(tokenAddress)}
          target="_blank"
          rel="noreferrer"
          className="rounded-md border border-border bg-panel px-3 py-2 text-xs font-medium hover:border-accent hover:bg-panel2"
        >
          Trade on <span className="text-accent2">{t.name}</span> →
        </a>
      ))}
    </div>
  );
}
