import Link from "next/link";

export const metadata = {
  title: "Guide · Smart Money Signals",
  description:
    "How to read Smart Money Signals — the 5 signal types, score tiers, risk tiers, when to buy, and the cross-validation pattern."
};

export const revalidate = 600;

export default function GuidePage() {
  return (
    <div className="space-y-6">
      <section className="glass glow rounded-2xl p-8">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-accent2/30 bg-accent2/10 px-3 py-1 text-xs font-medium text-accent2">
            <span>📚</span>
            <span>Full guide</span>
          </span>
        </div>
        <h1 className="text-3xl font-bold tracking-tight md:text-5xl">
          How to read{" "}
          <span className="bg-gradient-to-r from-accent via-accent2 to-green bg-clip-text text-transparent">
            Smart Money Signals
          </span>
        </h1>
        <p className="mt-4 max-w-2xl text-base text-muted md:text-lg">
          Everything you need to know to understand alerts, score conviction, and
          decide when to buy. Built on @birdeye_so&apos;s Token Holder Chart API.
        </p>
      </section>

      {/* SIGNAL TYPES */}
      <section className="glass rounded-2xl p-6">
        <h2 className="mb-4 text-xl font-semibold">⚡ Five signal types</h2>
        <div className="grid gap-3 md:grid-cols-2">
          <SignalRow
            emoji="🚨"
            name="CLUSTER"
            desc="2+ smart-money wallets buy the same token. Highest conviction. The bread-and-butter buy signal."
            border="border-red-500/30"
          />
          <SignalRow
            emoji="👑"
            name="ELITE"
            desc="A top-15 PnL leaderboard wallet buys solo. High-quality wallet, smaller cluster."
            border="border-amber/30"
          />
          <SignalRow
            emoji="🦅"
            name="STEALTH"
            desc="Holders growing fast (+10–200% in 30 min) while price stays flat. Catches accumulation BEFORE smart money confirms. Most predictive."
            border="border-cyan-400/30"
          />
          <SignalRow
            emoji="🩸"
            name="BLEED"
            desc="Holders dumping rapidly. Exit signal — community is fleeing. Avoid or take profit."
            border="border-red-400/30"
          />
          <SignalRow
            emoji="🎓"
            name="GRADUATION"
            desc="A pump.fun token has bonded to Raydium (around $69K mcap). Lifecycle event — full DEX trading begins."
            border="border-purple-400/30"
          />
        </div>
      </section>

      {/* SCORE TIERS */}
      <section className="glass rounded-2xl p-6">
        <h2 className="mb-4 text-xl font-semibold">📊 Score tiers (the X/100 number)</h2>
        <div className="overflow-hidden rounded-xl border border-border">
          <table className="w-full text-sm">
            <thead className="bg-panel/40 text-left text-[10px] uppercase tracking-wider text-muted">
              <tr>
                <th className="px-4 py-2">Score</th>
                <th className="px-4 py-2">Tier</th>
                <th className="px-4 py-2">What it means</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-border">
                <td className="px-4 py-3 font-mono font-semibold text-green">80–100</td>
                <td className="px-4 py-3 font-semibold text-green">🟢 CONVICTION</td>
                <td className="px-4 py-3 text-muted">Strongest — multiple alpha wallets agree</td>
              </tr>
              <tr className="border-t border-border">
                <td className="px-4 py-3 font-mono font-semibold text-green">60–79</td>
                <td className="px-4 py-3 font-semibold text-green">🟢 STRONG</td>
                <td className="px-4 py-3 text-muted">Solid signal, worth a position</td>
              </tr>
              <tr className="border-t border-border">
                <td className="px-4 py-3 font-mono font-semibold text-amber">35–59</td>
                <td className="px-4 py-3 font-semibold text-amber">🟡 MONITOR</td>
                <td className="px-4 py-3 text-muted">Wait — needs more confirmation</td>
              </tr>
              <tr className="border-t border-border">
                <td className="px-4 py-3 font-mono text-muted">&lt;35</td>
                <td className="px-4 py-3 text-muted">⚪ WATCH</td>
                <td className="px-4 py-3 text-muted">Too thin to act on</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* RISK TIERS */}
      <section className="glass rounded-2xl p-6">
        <h2 className="mb-4 text-xl font-semibold">⚠️ Risk tiers</h2>
        <div className="grid gap-3 md:grid-cols-3">
          <RiskCard
            tier="🟢 SAFE"
            color="text-green border-green/30 bg-green/5"
            desc="$50k+ liquidity, no wallet concentration. Size up if conviction is high."
          />
          <RiskCard
            tier="🟡 CAUTION"
            color="text-amber border-amber/30 bg-amber/5"
            desc="Medium liquidity ($1k–$50k) or some concentration. Small bag size only."
          />
          <RiskCard
            tier="🔴 RISKY"
            color="text-red-400 border-red-400/30 bg-red-400/5"
            desc="Low liquidity (<$1k) or one wallet holds >90% of supply (rug risk)."
          />
        </div>
      </section>

      {/* RULE OF THUMB */}
      <section className="glass rounded-2xl border-accent/30 bg-accent/5 p-6">
        <h2 className="mb-4 text-xl font-semibold text-accent">✅ Rule of thumb — &quot;is this one worth buying?&quot;</h2>
        <div className="grid gap-3 md:grid-cols-3">
          <Rule
            icon="✅"
            label="YES"
            color="border-green/40 bg-green/10 text-green"
            body="Cluster (2+ buyers) + Score ≥60 + Risk = SAFE or CAUTION"
          />
          <Rule
            icon="⚠️"
            label="MAYBE"
            color="border-amber/40 bg-amber/10 text-amber"
            body="Elite single buyer at top-15 wallet + Score ≥60 + SAFE"
          />
          <Rule
            icon="❌"
            label="NO"
            color="border-red-400/40 bg-red-400/10 text-red-400"
            body="MONITOR/WATCH score, RISKY tag, or single low-rank wallet"
          />
        </div>
      </section>

      {/* CROSS-VALIDATION */}
      <section className="glass glow relative overflow-hidden rounded-2xl border-2 border-cyan-400/40 p-6">
        <div
          className="pointer-events-none absolute inset-0 opacity-30"
          style={{
            background:
              "radial-gradient(600px 300px at 50% 0%, rgba(34,211,238,0.3), transparent)"
          }}
        />
        <div className="relative">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/60 bg-cyan-400/20 px-3 py-1 text-xs font-bold uppercase tracking-widest text-cyan-200">
              🦅 Highest conviction
            </span>
          </div>
          <h2 className="text-2xl font-bold tracking-tight md:text-3xl">
            <span className="bg-gradient-to-r from-cyan-300 via-accent2 to-purple-400 bg-clip-text text-transparent">
              Cross-validation signals
            </span>
          </h2>
          <p className="mt-2 max-w-3xl text-sm text-muted">
            When the bot fires <strong className="text-text">two different signal types on the SAME token</strong>{" "}
            within minutes, that&apos;s the highest-conviction setup possible. Two
            independent algorithms agreeing on the same alpha — hard to fake.
          </p>

          <div className="mt-5 grid gap-3 md:grid-cols-2">
            <div className="rounded-xl border-2 border-cyan-400/50 bg-cyan-400/5 p-4">
              <div className="flex items-center gap-2 text-sm font-bold text-cyan-300">
                <span>🦅 → 🚨</span>
                <span>Stealth → Cluster</span>
                <span className="rounded-full bg-cyan-400/20 px-2 py-0.5 text-[10px] uppercase tracking-wider text-cyan-200">
                  KILLER
                </span>
              </div>
              <p className="mt-2 text-sm text-muted">
                Stealth detector flagged holder accumulation FIRST. Then 2+ smart
                wallets piled in to confirm. <strong className="text-text">You beat smart money to the trade.</strong>
              </p>
            </div>
            <div className="rounded-xl border border-accent/40 bg-accent/5 p-4">
              <div className="flex items-center gap-2 text-sm font-bold text-accent">
                <span>🚨 → 🦅</span>
                <span>Cluster → Stealth</span>
              </div>
              <p className="mt-2 text-sm text-muted">
                Smart money bought first, then organic holders kept stacking after.
                <strong className="text-text"> The community confirmed smart money&apos;s call.</strong>
              </p>
            </div>
          </div>

          <div className="mt-5 rounded-xl border border-border bg-panel/40 p-4 text-sm">
            <div className="text-xs font-semibold uppercase tracking-widest text-muted">
              Recent cross-val hits (May 9)
            </div>
            <ul className="mt-2 space-y-1 text-sm text-text">
              <li>• <strong>$UFO</strong> · cross-val → blew up to <strong className="text-green">+1864%</strong> 🌙</li>
              <li>• <strong>$ALPHA</strong> · cross-val → pumped <strong className="text-green">+489%</strong></li>
              <li>• <strong>$Aliun</strong> · stealth predicted, 3 wallets confirmed 15 min later</li>
              <li>• <strong>$BBC</strong> · stealth predicted, 3 wallets confirmed 11 min later</li>
            </ul>
          </div>

          <p className="mt-4 text-xs text-muted">
            <strong className="text-cyan-300">How to spot it:</strong> the home page banner
            shows a live counter for predictive (stealth → cluster) and confirming (cluster → stealth)
            pairs. Click any card to view both signals side-by-side.
          </p>
        </div>
      </section>

      {/* CTA STRIP */}
      <section className="glass rounded-2xl p-6 text-center">
        <h2 className="text-xl font-semibold">Get alerts</h2>
        <p className="mt-2 text-sm text-muted">
          Every signal lands in your Telegram with one-click buy links. Free, no signup.
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <a
            href="https://t.me/PhantomEdgeSmartMoneyBot"
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-md bg-accent2 px-5 py-2.5 text-sm font-semibold text-bg hover:bg-accent2/90"
          >
            📲 Connect Telegram bot
          </a>
          <Link
            href="/track-record"
            className="rounded-md border border-border bg-panel/60 px-5 py-2.5 text-sm hover:border-accent"
          >
            📊 See track record
          </Link>
          <Link
            href="/"
            className="rounded-md border border-border bg-panel/60 px-5 py-2.5 text-sm hover:border-accent"
          >
            ← Back to dashboard
          </Link>
        </div>
      </section>
    </div>
  );
}

function SignalRow({
  emoji,
  name,
  desc,
  border
}: {
  emoji: string;
  name: string;
  desc: string;
  border: string;
}) {
  return (
    <div className={`rounded-xl border ${border} bg-panel/30 p-4`}>
      <div className="flex items-baseline gap-2">
        <span className="text-2xl">{emoji}</span>
        <span className="text-lg font-bold tracking-wide">{name}</span>
      </div>
      <p className="mt-2 text-sm text-muted">{desc}</p>
    </div>
  );
}

function RiskCard({ tier, color, desc }: { tier: string; color: string; desc: string }) {
  return (
    <div className={`rounded-xl border p-4 ${color}`}>
      <div className="text-lg font-bold">{tier}</div>
      <p className="mt-2 text-sm text-muted">{desc}</p>
    </div>
  );
}

function Rule({
  icon,
  label,
  color,
  body
}: {
  icon: string;
  label: string;
  color: string;
  body: string;
}) {
  return (
    <div className={`rounded-xl border p-4 ${color}`}>
      <div className="text-lg font-bold">
        {icon} {label}
      </div>
      <p className="mt-2 text-sm text-muted">{body}</p>
    </div>
  );
}
