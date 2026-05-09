"use client";
import { useEffect, useState } from "react";

export function OnboardingBanner({ walletCount }: { walletCount?: number }) {
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    const seen = localStorage.getItem("sms-onboarded");
    if (!seen) setDismissed(false);
  }, []);

  function close() {
    localStorage.setItem("sms-onboarded", "1");
    setDismissed(true);
  }

  if (dismissed) return null;

  return (
    <div className="glass relative overflow-hidden rounded-2xl border-accent/30 bg-accent/5 p-5">
      <div
        className="pointer-events-none absolute inset-0 opacity-40"
        style={{
          background: "radial-gradient(600px 200px at 100% 0%, rgba(124,92,255,0.18), transparent)"
        }}
      />
      <div className="relative">
        <div className="mb-3 flex items-center gap-2">
          <span className="rounded-md bg-accent px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
            new here?
          </span>
          <h3 className="text-base font-semibold">How this works in 3 lines</h3>
        </div>
        <ol className="space-y-1.5 text-sm text-muted">
          <li>
            <span className="font-mono text-accent2">1.</span> We track <strong className="text-text">{walletCount && walletCount > 0 ? `${walletCount.toLocaleString()}` : "490+"}</strong> top-PnL Solana wallets via Birdeye, plus holder-data on every fresh pump.fun mint.
          </li>
          <li>
            <span className="font-mono text-accent2">2.</span> When 2+ wallets cluster-buy, or holders quietly accumulate while price stays flat, we fire a signal — scored 0–100.
          </li>
          <li>
            <span className="font-mono text-accent2">3.</span> DM <a className="text-accent2 hover:underline" href="https://t.me/PhantomEdgeSmartMoneyBot" target="_blank">@PhantomEdgeSmartMoneyBot</a> with /start for instant signal alerts, or join <a className="text-accent2 hover:underline" href="https://t.me/Smart_MoneySol" target="_blank">@Smart_MoneySol</a> for live signals.
          </li>
        </ol>
        <button
          onClick={close}
          aria-label="Dismiss"
          className="absolute right-0 top-0 h-7 w-7 rounded-md text-muted hover:bg-panel hover:text-text"
        >
          ×
        </button>
      </div>
    </div>
  );
}
