import Link from "next/link";
import { publicClient } from "@/lib/db";

export const metadata = {
  title: "How it works · Smart Money Signals",
  description: "Sprint 3 build on Birdeye Token Holder Chart API. 24-hour turnaround. Stealth accumulation + graduation detection on top of cluster + elite signals."
};

export const revalidate = 300; // re-pull counts every 5 min

async function getCounts() {
  const sb = publicClient();
  if (!sb) return { wallets: 0, tokens: 0 };
  const [{ count: walletCount }, snap] = await Promise.all([
    sb.from("wallets").select("address", { count: "exact", head: true }),
    sb.from("app_state").select("value").eq("key", "holder_snapshots").maybeSingle()
  ]);
  const tokens = snap.data?.value ? Object.keys((snap.data.value as any) || {}).length : 0;
  return { wallets: walletCount ?? 0, tokens };
}

export default async function About() {
  const { wallets, tokens } = await getCounts();
  const walletLabel = wallets > 0 ? wallets.toLocaleString() : "hundreds of";
  const tokenLabel = tokens > 0 ? tokens.toLocaleString() : "hundreds of";
  return (
    <div className="prose prose-invert mx-auto max-w-3xl space-y-6">
      <h1 className="text-3xl font-bold">How Smart Money Signals works</h1>

      <p className="text-muted">
        A real-time alpha feed built on the <a className="text-accent2" href="https://bds.birdeye.so">Birdeye Data API</a>.
        We watch <strong className="text-text">{walletLabel}</strong> high-PnL Solana wallets and emit a signal when multiple of them
        independently buy the same token in a short window. We also track <strong className="text-text">{tokenLabel}</strong> tokens
        for stealth holder-accumulation patterns.
      </p>

      <Section title="1. Wallet universe">
        We seed {walletLabel} known smart-money wallets (top traders, profitable memecoin snipers,
        public Birdeye gainers-leaderboard wallets). Every 5 minutes a worker re-pulls each
        wallet&apos;s recent trades from Birdeye and recomputes 30-day realized PnL using
        average-cost basis. Wallets are then re-ranked.
      </Section>

      <Section title="2. Signal detection">
        Every 5 minutes we scan recent buys across all tracked wallets. When ≥2 wallets buy
        the same token within 60 minutes, the token becomes a signal candidate. Each candidate
        gets a score from 0–100:
        <pre className="mt-3 rounded-md border border-border bg-panel p-3 text-xs">
{`buyer_weight   = Σ 1 / sqrt(rank)        (rewards top-ranked buyers)
volume_weight  = log10(1 + USD volume) / 5
recency_weight = 1 / (1 + minutes / 30)
score          = 25·buyer + 25·volume + 50·recency  (clamped 0–100)`}
        </pre>
        Signals scoring ≥30 are persisted; ≥70 are cross-posted to X (gated by free-tier limits).
      </Section>

      <Section title="3. Enrichment">
        Each signal is enriched with token metadata from Birdeye: price, liquidity, market cap,
        24h volume, top-10 holder concentration. We refresh prices every 15 minutes so the
        dashboard shows live <em>% since signal</em> receipts.
      </Section>

      <Section title="4. Distribution">
        Signals are pushed to:
        <ul className="mt-2 list-disc pl-5">
          <li><a className="text-accent2" href="https://t.me/PhantomEdgeSmartMoneyBot" target="_blank">Telegram bot</a> — DM /start to subscribe, every signal arrives instantly</li>
          <li><a className="text-accent2" href="https://t.me/Smart_MoneySol" target="_blank">Telegram channel</a> — live signal feed, chat, share alpha</li>
          <li>Discord — connect your server webhook with /discord in the bot</li>
          <li>X/Twitter — score ≥75 only (free-tier rate-limited to 5/day)</li>
          <li>This dashboard — public read, ranked feed with live SSE updates</li>
          <li>Embeddable widget — drop <code>/embed/feed</code> in any iframe</li>
        </ul>
      </Section>

      <Section title="🦅 Sprint 3 Build — Token Holder Chart API">
        <div className="mb-4 rounded-xl border border-cyan-400/30 bg-cyan-400/5 p-5">
          <div className="text-xs font-bold uppercase tracking-widest text-cyan-300">24-hour turnaround · two-sided alpha</div>
          <ul className="mt-3 space-y-2 text-sm">
            <li><strong className="text-cyan-300">May 7</strong> — Birdeye releases the Token Holder Chart API</li>
            <li><strong className="text-cyan-300">May 8</strong> — we ship <strong>three new signal types</strong> built on top of it:</li>
            <li className="ml-4">
              🦅 <strong>Stealth Accumulation</strong> — fires when holders grow ≥3% in minutes while price stays flat.
              The pattern price charts can&apos;t show. <Link href="/signal/223" className="text-cyan-300 hover:underline">First fire: $HATCHER #223</Link>.
            </li>
            <li className="ml-4">
              🩸 <strong>Holder Bleed</strong> — the inverse pattern. Fires when holders distribute ≥3% while price still holds — the early rug-warning that price charts confirm too late.
              Same data feed, opposite use case. <strong className="text-red-300">Two-sided alpha from one API.</strong>
            </li>
            <li className="ml-4">
              🎓 <strong>Pump.fun → Raydium Graduation</strong> — detects when a fresh pump.fun mint we just discovered crosses the bonding-curve threshold and unlocks DEX trading.
            </li>
            <li>HolderChart on every signal page — multi-source line chart of holder count over time.</li>
          </ul>
        </div>
        <p className="mb-4 text-muted">
          Smart Money Signals is a Birdeye-native product. We use the{" "}
          <strong className="text-text">Token Holder Chart API as the foundation</strong> for stealth detection plus{" "}
          <strong className="text-text">11 other Birdeye endpoints</strong> for wallet discovery, signal detection,
          enrichment, risk scoring, and live tracking.
        </p>

        <div className="space-y-4">
          <div>
            <div className="text-xs uppercase tracking-wider font-bold text-cyan-300">🦅 Sprint 3 — Token Holder Chart</div>
            <ul className="mt-1 list-disc pl-5 text-sm">
              <li><code>/defi/token_overview</code> &nbsp;<code>holder</code> field — live holder count, the foundation of stealth detection. Compared against historical snapshots to surface tokens where holders are accumulating quietly while price stays flat.</li>
            </ul>
          </div>

          <div>
            <div className="text-xs uppercase tracking-wider text-muted">Wallet discovery</div>
            <ul className="mt-1 list-disc pl-5 text-sm">
              <li><code>/trader/gainers-losers</code> — pulls top-PnL wallets across today/yesterday/1W/1M (4 windows × 200 pages = up to 8,000 candidates)</li>
            </ul>
          </div>

          <div>
            <div className="text-xs uppercase tracking-wider text-muted">Trade ingestion</div>
            <ul className="mt-1 list-disc pl-5 text-sm">
              <li><code>/trader/txs/seek_by_time</code> — wallet trade history (Birdeye fallback when Helius is exhausted)</li>
              <li><code>/v1/wallet/token_list</code> — wallet portfolio / live holdings on /wallet/[address] pages</li>
            </ul>
          </div>

          <div>
            <div className="text-xs uppercase tracking-wider text-muted">Token data &amp; pricing</div>
            <ul className="mt-1 list-disc pl-5 text-sm">
              <li><code>/defi/token_overview</code> — symbol, name, price, liquidity, market cap, 24h volume (every signal enriched)</li>
              <li><code>/defi/price</code> — single-token live price</li>
              <li><code>/defi/multi_price</code> — batch price refresh for live PnL tracking</li>
              <li><code>/defi/ohlcv</code> — price candles for signal performance chart</li>
            </ul>
          </div>

          <div>
            <div className="text-xs uppercase tracking-wider text-muted">Risk &amp; security</div>
            <ul className="mt-1 list-disc pl-5 text-sm">
              <li><code>/defi/v3/token/holder</code> — top-10 holder concentration (rug detection: blocks signals when top10 &gt; 60%)</li>
              <li><code>/defi/token_security</code> — mint authority, freeze authority, transfer fee checks</li>
              <li><code>/defi/v2/markets</code> — DEX market depth and liquidity sources</li>
            </ul>
          </div>

          <div>
            <div className="text-xs uppercase tracking-wider text-muted">Discovery &amp; trending</div>
            <ul className="mt-1 list-disc pl-5 text-sm">
              <li><code>/defi/token_trending</code> — Birdeye trending list, used for hybrid signal type</li>
              <li><code>/defi/v3/token/trade</code> — cross-wallet activity rotation feature</li>
              <li><code>/defi/v3/token/new_listing</code> — new-token discovery for /tokens/new feed</li>
            </ul>
          </div>
        </div>

        <p className="mt-4 text-xs text-muted">
          Polling is split across Helius (1M credits/mo) for high-frequency wallet history and
          Birdeye for everything else. This keeps Birdeye CU usage focused on the high-value
          enrichment calls that power the core product.
        </p>
      </Section>

      <Section title="Open source">
        Full source is on <a className="text-accent2" href="https://github.com/Joederpz/smart-money-signals" target="_blank">GitHub</a>.
        Built for the Birdeye <a className="text-accent2" href="https://bds.birdeye.so/blog/detail/birdeye-data-build-in-public-competition-7000-in-rewards-for-on-chain-builders" target="_blank">Build-in-Public</a> Sprint 3.
      </Section>

      <p className="border-t border-border pt-6 text-xs text-muted">
        Not financial advice. Smart-money behavior is a heuristic, not a guarantee — wallets get
        rugged, tokens get dumped. Always do your own research.
      </p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mt-8 text-xl font-semibold">{title}</h2>
      <div className="mt-2">{children}</div>
    </section>
  );
}
