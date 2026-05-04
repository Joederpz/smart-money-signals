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

const TOOLS: Tool[] = [
  {
    name: "Trojan",
    short: "TR",
    url: (a) => `https://t.me/solana_trojanbot?start=${a}`
  },
  {
    name: "BonkBot",
    short: "BB",
    url: (a) => `https://t.me/bonkbot_bot?start=ref_${a}`
  },
  {
    name: "Photon",
    short: "PH",
    url: (a) => `https://photon-sol.tinyastro.io/en/lp/${a}`
  },
  {
    name: "Maestro",
    short: "MA",
    url: (a) => `https://t.me/maestro?start=${a}`
  },
  {
    name: "Jupiter",
    short: "JUP",
    url: (a) => `https://jup.ag/swap/SOL-${a}`
  }
];

export function TradeLinks({ tokenAddress, compact }: { tokenAddress: string; compact?: boolean }) {
  if (compact) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {TOOLS.map((t) => (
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
      {TOOLS.map((t) => (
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
