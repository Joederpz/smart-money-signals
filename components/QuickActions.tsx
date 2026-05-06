"use client";
import { useState } from "react";

export function QuickActions({
  tokenAddress,
  symbol,
  signalId
}: {
  tokenAddress: string;
  symbol: string | null;
  signalId?: number;
}) {
  const [copied, setCopied] = useState(false);

  function copy(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    navigator.clipboard.writeText(tokenAddress).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }

  const sym = symbol || tokenAddress.slice(0, 6);
  const tweetText = encodeURIComponent(
    `🚨 Smart Money Signal: $${sym} — multiple top Solana wallets just bought.\n\n#Birdeye #${sym} #Solana`
  );
  const tweetUrl = encodeURIComponent(
    `https://smart-money-sol.vercel.app/${signalId ? `signal/${signalId}` : `token/${tokenAddress}`}`
  );

  return (
    <div className="flex items-center gap-1.5">
      <Btn onClick={copy} title={copied ? "Copied!" : "Copy address"}>
        {copied ? "✓" : "⧉"}
      </Btn>
      <Btn
        href={`https://twitter.com/intent/tweet?text=${tweetText}&url=${tweetUrl}`}
        title="Share on X"
      >
        ↗
      </Btn>
      <Btn
        href={`https://birdeye.so/token/${tokenAddress}?chain=solana`}
        title="Open in Birdeye"
      >
        🦅
      </Btn>
    </div>
  );
}

function Btn({
  children,
  onClick,
  href,
  title
}: {
  children: React.ReactNode;
  onClick?: (e: React.MouseEvent) => void;
  href?: string;
  title: string;
}) {
  const cls =
    "inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-panel/50 text-xs text-muted transition hover:border-accent hover:text-text";
  if (href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        title={title}
        className={cls}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </a>
    );
  }
  return (
    <button title={title} className={cls} onClick={onClick}>
      {children}
    </button>
  );
}
