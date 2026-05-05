import "./globals.css";
import type { Metadata } from "next";
import Link from "next/link";
import { PushButton } from "@/components/PushButton";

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

export const metadata: Metadata = {
  title: "Smart Money Signals — Powered by Birdeye",
  description:
    "Real-time signals from Solana's top-performing wallets. Track what smart money is buying, ranked by PnL.",
  manifest: "/manifest.json",
  themeColor: "#7c5cff",
  openGraph: {
    title: "Smart Money Signals",
    description: "Real-time signals from Solana's top-performing wallets.",
    type: "website"
  }
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-bg text-text">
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
              <NavLink href="/trending">Trending</NavLink>
              <NavLink href="/leaderboard">Leaders</NavLink>
              <NavLink href="/stats">Stats</NavLink>
              <NavLink href="/discover">Discover</NavLink>
              <NavLink href="/search">Search</NavLink>
              <Link
                href="/api-docs"
                className="hidden rounded-md px-2 py-1.5 hover:text-text xl:inline"
              >
                API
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
            <PushButton />
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-6 py-8">{children}</main>
        <footer className="mt-16 border-t border-border py-8 text-center text-xs text-muted">
          Built with <a className="text-accent2 hover:underline" href="https://bds.birdeye.so">Birdeye Data API</a> ·{" "}
          <Link className="text-accent2 hover:underline" href="/track-record">Track record</Link> ·{" "}
          <Link className="text-accent2 hover:underline" href="/api-docs">API</Link> ·{" "}
          <Link className="text-accent2 hover:underline" href="/widget">Embed</Link> ·{" "}
          <a className="text-accent2 hover:underline" href="https://t.me/Smart_MoneySol" target="_blank">Telegram</a> ·{" "}
          <a className="text-accent2 hover:underline" href="https://t.me/PhantomEdgeSmartMoneyBot" target="_blank">Alerts bot</a> ·{" "}
          <a className="text-accent2 hover:underline" href="https://github.com/Joederpz/smart-money-signals" target="_blank">GitHub</a> ·{" "}
          <a className="text-accent2 hover:underline" href="/feed.xml">RSS</a> · Not financial advice
        </footer>
      </body>
    </html>
  );
}
