"use client";
import { useState } from "react";

/**
 * Small inline copy-to-clipboard button for a Solana token / wallet address.
 * Truncates by default; full address copies on click.
 */
export function CopyAddress({
  address,
  truncate = false,
  className = ""
}: {
  address: string;
  truncate?: boolean;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  function onClick() {
    try {
      navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {}
  }

  const display = truncate ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;

  return (
    <button
      type="button"
      onClick={onClick}
      title={copied ? "Copied!" : "Copy address"}
      className={`group inline-flex items-center gap-1.5 rounded-md border border-border/50 bg-panel/40 px-2 py-0.5 font-mono text-[11px] text-muted transition hover:border-accent/40 hover:text-text ${className}`}
    >
      <span>{display}</span>
      <span aria-hidden className="text-[10px] opacity-60 group-hover:opacity-100">
        {copied ? "✓" : "⎘"}
      </span>
    </button>
  );
}
