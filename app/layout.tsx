import "./globals.css";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Smart Money Signals — Powered by Birdeye",
  description:
    "Real-time signals from Solana's top-performing wallets. Track what smart money is buying, ranked by PnL.",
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
          <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
            <Link href="/" className="flex items-center gap-2">
              <div className="h-7 w-7 rounded-md bg-gradient-to-br from-accent to-accent2 glow" />
              <span className="font-semibold tracking-tight">Smart Money Signals</span>
              <span className="ml-2 rounded-full border border-border px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted">
                Birdeye API
              </span>
            </Link>
            <nav className="flex items-center gap-5 text-sm text-muted">
              <Link href="/" className="hover:text-text">Signals</Link>
              <Link href="/leaderboard" className="hover:text-text">Leaderboard</Link>
              <Link href="/stats" className="hover:text-text">Stats</Link>
              <Link href="/search" className="hover:text-text">Search</Link>
              <Link href="/about" className="hover:text-text hidden md:inline">About</Link>
              <a
                href="https://t.me/smartmoneysignals"
                target="_blank"
                className="rounded-md border border-border bg-panel px-3 py-1.5 text-text hover:border-accent"
              >
                Telegram
              </a>
            </nav>
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-6 py-8">{children}</main>
        <footer className="mt-16 border-t border-border py-8 text-center text-xs text-muted">
          Built with <a className="text-accent2 hover:underline" href="https://bds.birdeye.so">Birdeye Data API</a> ·
          Open source on <a className="text-accent2 hover:underline" href="https://github.com">GitHub</a> · Not financial advice
        </footer>
      </body>
    </html>
  );
}
