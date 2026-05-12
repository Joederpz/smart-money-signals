import "./globals.css";
import type { Metadata } from "next";
import Link from "next/link";
import { PushButton } from "@/components/PushButton";
import { LiveSignalToast } from "@/components/LiveSignalToast";
import { OnboardingModal } from "@/components/OnboardingModal";
import { publicClient } from "@/lib/db";

function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="rounded-md px-2 py-1.5 hover:bg-panel hover:text-text md:px-3"
    >
      {children}
    </Link>
  );
}

// Dynamic metadata — pulls live wallet count, hit rate, and best call so
// SEO snippets and social cards never go stale. Re-evaluates per request
// (cached at the edge via Next.js for a short window).
export async function generateMetadata(): Promise<Metadata> {
  let walletCount = 0;
  let hitRate: number | null = null;
  let bestSym: string | null = null;
  let bestPeak: number | null = null;
  try {
    const sb = publicClient();
    if (sb) {
      const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const [{ count: wc }, { data: sigs }] = await Promise.all([
        sb.from("wallets").select("address", { count: "exact", head: true }),
        sb.from("signals").select("token_symbol, peak_pct").gte("detected_at", since7d).not("peak_pct", "is", null)
      ]);
      walletCount = wc ?? 0;
      const tracked = (sigs || []) as any[];
      const wins = tracked.filter(s => s.peak_pct > 0).length;
      if (tracked.length > 0) hitRate = Math.round((wins / tracked.length) * 100);
      const best = tracked.sort((a, b) => (b.peak_pct ?? 0) - (a.peak_pct ?? 0))[0];
      if (best) { bestSym = best.token_symbol; bestPeak = Math.round(best.peak_pct); }
    }
  } catch {}

  const walletLabel = walletCount > 0 ? walletCount.toLocaleString() : "hundreds of";
  const stats = [
    hitRate != null ? `${hitRate}% peak hit rate · 7d` : null,
    bestSym && bestPeak != null ? `best call $${bestSym} +${bestPeak.toLocaleString()}%` : null
  ].filter(Boolean).join(" · ");
  const description = `Real-time alerts when 2+ elite Solana wallets cluster-buy the same token. Tracking ${walletLabel} top-PnL wallets across every Solana DEX.${stats ? " " + stats + "." : ""}`;
  const ogAlt = `Smart Money Signals — live Solana alpha from ${walletLabel} top-PnL wallets`;

  return {
    metadataBase: new URL("https://smart-money-sol.vercel.app"),
    title: "Smart Money Signals — Real-time Solana alpha · Built on Birdeye",
    description,
    manifest: "/manifest.json",
    themeColor: "#7c5cff",
    openGraph: {
      title: "Smart Money Signals — Real-time Solana alpha",
      description,
      type: "website",
      url: "https://smart-money-sol.vercel.app",
      siteName: "Smart Money Signals",
      images: [{ url: "/api/og/home", width: 1200, height: 630, alt: ogAlt }]
    },
    twitter: {
      card: "summary_large_image",
      title: "Smart Money Signals — Real-time Solana alpha",
      description,
      images: ["/api/og/home"]
    }
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-bg text-text">
        {/* JSON-LD: Organization + WebSite for SEO/share crawlers. Helps the
            site appear with logo + sitelinks search box in Google results. */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "Organization",
                  name: "Smart Money Signals",
                  url: "https://smart-money-sol.vercel.app",
                  logo: "https://smart-money-sol.vercel.app/api/og/home",
                  sameAs: [
                    "https://t.me/Smart_MoneySol",
                    "https://t.me/PhantomEdgeSmartMoneyBot",
                    "https://x.com/Smart_MoneySol",
                    "https://github.com/Joederpz/smart-money-signals"
                  ]
                },
                {
                  "@type": "WebSite",
                  name: "Smart Money Signals",
                  url: "https://smart-money-sol.vercel.app",
                  description:
                    "Real-time alerts when 2+ elite Solana wallets cluster-buy the same token. Built on Birdeye Data API.",
                  potentialAction: {
                    "@type": "SearchAction",
                    target: "https://smart-money-sol.vercel.app/search?q={search_term_string}",
                    "query-input": "required name=search_term_string"
                  }
                }
              ]
            })
          }}
        />
        <header className="sticky top-0 z-40 border-b border-border bg-bg/80 backdrop-blur">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 md:px-6 md:py-4">
            <Link href="/" className="flex shrink-0 items-center gap-2">
              <div className="h-7 w-7 rounded-md bg-gradient-to-br from-accent to-accent2 glow" />
              <span className="hidden font-semibold tracking-tight sm:inline">Smart Money Signals</span>
              <span className="font-semibold tracking-tight sm:hidden">SMS</span>
              <span className="ml-1 hidden rounded-full border border-border px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted lg:inline">
                Birdeye API
              </span>
            </Link>
            <nav className="flex items-center gap-1 text-sm text-muted md:gap-3">
              <NavLink href="/">Signals</NavLink>
              <NavLink href="/track-record">Track record</NavLink>
              <NavLink href="/case-study">Case study</NavLink>
              <NavLink href="/trending">Trending</NavLink>
              <NavLink href="/leaderboard">Leaders</NavLink>
              <NavLink href="/stats">Stats</NavLink>
              <NavLink href="/discover">Discover</NavLink>
              <NavLink href="/search">Search</NavLink>
              <Link
                href="/api-docs"
                className="rounded-md border border-purple-500/30 bg-purple-500/10 px-2 py-1.5 text-purple-300 hover:bg-purple-500/20"
              >
                API <span className="hidden sm:inline">v1 🆕</span>
              </Link>
              <Link
                href="/widget"
                className="hidden rounded-md px-2 py-1.5 hover:text-text xl:inline"
              >
                Embed
              </Link>
              <Link
                href="/about"
                className="hidden rounded-md px-2 py-1.5 hover:text-text lg:inline"
              >
                About
              </Link>
            </nav>
            {/* Telegram CTA — prominent in nav */}
            <div className="flex items-center gap-2">
              <a
                href="https://t.me/PhantomEdgeSmartMoneyBot"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 rounded-md bg-gradient-to-r from-accent to-accent2 px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 transition-opacity"
                title="Get live signal alerts on Telegram"
              >
                <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.894 8.221-1.97 9.28c-.145.658-.537.818-1.084.508l-3-2.21-1.447 1.394c-.16.16-.295.295-.605.295l.213-3.053 5.56-5.023c.242-.213-.054-.333-.373-.12l-6.871 4.326-2.962-.924c-.643-.204-.657-.643.136-.953l11.57-4.461c.537-.194 1.006.131.833.94z"/>
                </svg>
                <span className="hidden sm:inline">Get Alerts</span>
              </a>
              <PushButton />
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-6 py-8 pb-24 md:pb-8">{children}</main>

        {/* First-visit onboarding modal. Three-step tour, dismissed forever
            via localStorage (key: sms-onboarded-v1). Bump key on relaunches. */}
        <OnboardingModal />

        {/* Live signal toast — pops in top-right when a new signal fires.
            Polls every 15s. Gives the site a real "live" feel without SSE
            infrastructure. */}
        <LiveSignalToast />

        {/* Mobile sticky Telegram bar */}
        <div className="fixed bottom-0 left-0 right-0 z-50 border-t border-border bg-bg/95 backdrop-blur px-4 py-3 md:hidden">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-text truncate">Get free signal alerts</div>
              <div className="text-[10px] text-muted truncate">Live buy links · 2+ elite wallet clusters</div>
            </div>
            <div className="flex gap-2 shrink-0">
              <a
                href="https://t.me/Smart_MoneySol"
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-md border border-accent/40 bg-accent/10 px-3 py-2 text-xs font-medium text-accent hover:bg-accent/20"
              >
                Channel
              </a>
              <a
                href="https://t.me/PhantomEdgeSmartMoneyBot"
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-md bg-gradient-to-r from-accent to-accent2 px-3 py-2 text-xs font-semibold text-white hover:opacity-90"
              >
                🤖 Alert Bot →
              </a>
            </div>
          </div>
        </div>

        <footer className="mt-16 border-t border-border py-8 text-center text-xs text-muted">
          <div className="mx-auto max-w-4xl space-y-2 px-4">
            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
              <span>Built with</span>
              <a className="text-accent2 hover:underline" href="https://bds.birdeye.so">Birdeye Data API</a>
              <span>·</span>
              <Link className="text-accent2 hover:underline" href="/about">How it works</Link>
              <span>·</span>
              <Link className="text-accent2 hover:underline" href="/track-record">Track record</Link>
              <span>·</span>
              <Link className="text-accent2 hover:underline" href="/api-docs">API v1</Link>
              <span>·</span>
              <Link className="text-accent2 hover:underline" href="/sdk">SDK</Link>
              <span>·</span>
              <Link className="text-accent2 hover:underline" href="/widget">Embed</Link>
              <span>·</span>
              <Link className="text-accent2 hover:underline" href="/integrations/discord">Discord webhook</Link>
              <span>·</span>
              <Link className="text-accent2 hover:underline" href="/status">Status</Link>
              <span>·</span>
              <a className="text-accent2 hover:underline" href="/feed.xml">RSS</a>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
              <a className="text-accent2 hover:underline" href="https://t.me/Smart_MoneySol" target="_blank">Telegram channel</a>
              <span>·</span>
              <a className="text-accent2 hover:underline" href="https://t.me/PhantomEdgeSmartMoneyBot" target="_blank">Alerts bot</a>
              <span>·</span>
              <a className="text-accent2 hover:underline" href="https://x.com/Smart_MoneySol" target="_blank">X / Twitter</a>
              <span>·</span>
              <a className="text-accent2 hover:underline" href="https://github.com/Joederpz/smart-money-signals" target="_blank">GitHub</a>
            </div>
            <div className="pt-1 text-[10px] text-muted/80">Not financial advice</div>
          </div>
        </footer>
      </body>
    </html>
  );
}
