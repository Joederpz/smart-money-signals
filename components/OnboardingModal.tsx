"use client";

/**
 * First-visit onboarding modal. Three-step tour:
 *  1. What we do
 *  2. Where to get alerts
 *  3. Track record + how to verify
 *
 * Persists dismissal in localStorage under "sms-onboarded-v1". Bumping that
 * key (e.g. "v2") shows it again to all returning visitors after a relaunch.
 *
 * Renders nothing on the server — gated behind useEffect so SSR HTML stays clean.
 */
import Link from "next/link";
import { useEffect, useState } from "react";

const STORAGE_KEY = "sms-onboarded-v1";

export function OnboardingModal() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);

  useEffect(() => {
    try {
      if (typeof window === "undefined") return;
      const done = window.localStorage.getItem(STORAGE_KEY);
      if (done) return;
      // Don't fire instantly — wait a beat so the dashboard renders first
      const t = setTimeout(() => setOpen(true), 700);
      return () => clearTimeout(t);
    } catch {}
  }, []);

  function dismiss() {
    try {
      window.localStorage.setItem(STORAGE_KEY, new Date().toISOString());
    } catch {}
    setOpen(false);
  }

  if (!open) return null;

  const steps = [
    {
      title: "Real-time alpha from Solana's top traders",
      body: (
        <>
          Smart Money Signals watches <strong className="text-text">~600 high-PnL Solana wallets</strong> in real time.
          When two or more of them cluster-buy the same token within 60 minutes, we fire a signal.
          <div className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
            <Pill emoji="🚀" label="Cluster" sub="≥2 wallets, 60m" />
            <Pill emoji="🦅" label="Stealth" sub="holders +3% flat" />
            <Pill emoji="🎓" label="Graduation" sub="pump → raydium" />
          </div>
        </>
      )
    },
    {
      title: "Get alerts where you already live",
      body: (
        <>
          <div className="space-y-2 text-sm">
            <ChannelRow
              icon="💬"
              name="Telegram bot"
              detail="DM /start — every signal arrives instantly. Filters, watchlists, /price, /risk."
              href="https://t.me/PhantomEdgeSmartMoneyBot"
            />
            <ChannelRow
              icon="⌬"
              name="Discord webhook"
              detail="Paste a webhook URL, get a rich embed in your server within seconds."
              href="/integrations/discord"
              internal
            />
            <ChannelRow
              icon="🐦"
              name="X / Twitter"
              detail="High-confidence signals auto-posted to @Smart_MoneySol."
              href="https://x.com/Smart_MoneySol"
            />
            <ChannelRow
              icon="📡"
              name="REST API + SDK"
              detail="60 req/min, no key. npm i @smartmoney/sdk."
              href="/sdk"
              internal
            />
          </div>
        </>
      )
    },
    {
      title: "Don't trust — verify",
      body: (
        <>
          <div className="text-sm">
            Every signal has a public detail page with the wallets that bought, price-at-signal, live PnL,
            and peak. The aggregate hit rate and best calls are continuously tracked.
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
            <Pill emoji="📈" label="Track record" sub="hit rate + best calls" href="/track-record" />
            <Pill emoji="🧮" label="Backtest" sub="API v1/backtest" href="/api-docs#backtest" />
            <Pill emoji="🩺" label="Status" sub="live pipeline health" href="/status" />
            <Pill emoji="🛠" label="Open source" sub="GitHub repo" href="https://github.com/Joederpz/smart-money-signals" external />
          </div>
        </>
      )
    }
  ];

  const cur = steps[step];
  const isLast = step === steps.length - 1;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss();
      }}
      role="dialog"
      aria-modal="true"
    >
      <div className="relative w-full max-w-lg rounded-2xl border border-border bg-bg p-6 shadow-2xl">
        <button
          onClick={dismiss}
          aria-label="Close"
          className="absolute right-3 top-3 rounded-md p-1.5 text-muted hover:bg-panel hover:text-text"
        >
          ✕
        </button>

        <div className="flex items-center gap-1.5">
          {steps.map((_, i) => (
            <span
              key={i}
              className={`h-1 flex-1 rounded-full transition ${i <= step ? "bg-accent" : "bg-border"}`}
            />
          ))}
        </div>

        <h2 className="mt-5 text-xl font-bold tracking-tight">{cur.title}</h2>
        <div className="mt-3 text-sm text-muted">{cur.body}</div>

        <div className="mt-6 flex items-center justify-between">
          <button
            onClick={dismiss}
            className="text-xs text-muted hover:text-text"
          >
            Skip tour
          </button>
          <div className="flex items-center gap-2">
            {step > 0 && (
              <button
                onClick={() => setStep(step - 1)}
                className="rounded-md border border-border bg-panel px-3 py-1.5 text-xs hover:text-text"
              >
                Back
              </button>
            )}
            <button
              onClick={() => (isLast ? dismiss() : setStep(step + 1))}
              className="rounded-md bg-gradient-to-r from-accent to-accent2 px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90"
            >
              {isLast ? "Done — let me explore" : "Next →"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Pill({
  emoji,
  label,
  sub,
  href,
  external
}: {
  emoji: string;
  label: string;
  sub: string;
  href?: string;
  external?: boolean;
}) {
  const body = (
    <div className="rounded-lg border border-border bg-panel p-2.5 text-center transition hover:border-accent/40">
      <div className="text-base">{emoji}</div>
      <div className="mt-0.5 text-[11px] font-semibold text-text">{label}</div>
      <div className="text-[10px] text-muted">{sub}</div>
    </div>
  );
  if (!href) return body;
  if (external) {
    return (
      <a href={href} target="_blank" rel="noopener" className="block">
        {body}
      </a>
    );
  }
  return (
    <Link href={href} className="block">
      {body}
    </Link>
  );
}

function ChannelRow({
  icon,
  name,
  detail,
  href,
  internal
}: {
  icon: string;
  name: string;
  detail: string;
  href: string;
  internal?: boolean;
}) {
  const inner = (
    <div className="flex items-start gap-2.5 rounded-md border border-border bg-panel/40 p-2.5 transition hover:border-accent/40 hover:bg-panel/80">
      <div className="text-lg leading-tight">{icon}</div>
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-semibold text-text">{name}</div>
        <div className="text-[11px] text-muted">{detail}</div>
      </div>
      <div className="text-xs text-muted">→</div>
    </div>
  );
  if (internal) {
    return (
      <Link href={href} className="block">
        {inner}
      </Link>
    );
  }
  return (
    <a href={href} target="_blank" rel="noopener" className="block">
      {inner}
    </a>
  );
}
