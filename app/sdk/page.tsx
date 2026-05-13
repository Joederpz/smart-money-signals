/**
 * /sdk — Public landing page for the @smartmoney/sdk TypeScript client.
 *
 * Mirrors the README in a marketing-friendly format. Designed to be the page
 * we link from /api-docs, the homepage, and launch tweets.
 */
"use client";
import Link from "next/link";
import { useState } from "react";

export const dynamic = "force-static";

const EXAMPLES = [
  {
    label: "List stealth signals",
    code: `import { SmartMoney } from "@smartmoney/sdk";

const sms = new SmartMoney();
const { data } = await sms.signals.list({ kind: "stealth", limit: 10 });

for (const sig of data) {
  console.log(\`\${sig.token.symbol} · score \${sig.score} · peak \${sig.performance.peak_pct ?? "—"}%\`);
}`
  },
  {
    label: "Backtest a strategy",
    code: `const bt = await sms.backtest({
  strategy: "stealth",   // all | cluster | elite | stealth | graduation | bleed
  days: 30,
  stakeUsd: 100,
});

console.log(\`Hit rate \${bt.hit_rate_pct}% · p95 peak \${bt.peak_pct.p95}%\`);
console.log(\`$100 in every signal → $\${bt.portfolio.peak_value_usd} at peak\`);`
  },
  {
    label: "Stream into Discord",
    code: `import { SmartMoney } from "@smartmoney/sdk";

const sms = new SmartMoney();
const seen = new Set<number>();

setInterval(async () => {
  const { data } = await sms.signals.list({ kind: "stealth", limit: 5 });
  for (const sig of data) {
    if (seen.has(sig.id)) continue;
    seen.add(sig.id);
    await fetch(process.env.DISCORD_WEBHOOK!, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: \`🦅 \${sig.token.symbol} · \${sig.url}\` }),
    });
  }
}, 30_000);`
  },
  {
    label: "Iterate every signal",
    code: `// Pages automatically — no offset bookkeeping
for await (const sig of sms.signals.iterate({ kind: "stealth" })) {
  process.stdout.write(\`\${sig.token.symbol}\\n\`);
}`
  }
];

export default function SdkPage() {
  const [tab, setTab] = useState(0);
  const [copiedInstall, setCopiedInstall] = useState(false);
  const [copiedExample, setCopiedExample] = useState(false);

  function copy(text: string, kind: "install" | "example") {
    navigator.clipboard.writeText(text);
    if (kind === "install") {
      setCopiedInstall(true);
      setTimeout(() => setCopiedInstall(false), 1500);
    } else {
      setCopiedExample(true);
      setTimeout(() => setCopiedExample(false), 1500);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      {/* Hero */}
      <div className="rounded-2xl border border-purple-400/30 bg-gradient-to-br from-purple-500/10 via-bg to-cyan-500/5 p-8">
        <div className="text-[10px] font-bold uppercase tracking-widest text-purple-300">
          @smartmoney/sdk · v0.1 · TypeScript
        </div>
        <h1 className="mt-2 text-4xl font-bold tracking-tight">Build on Smart Money Signals</h1>
        <p className="mt-3 max-w-2xl text-muted">
          Official TypeScript client for the public API. Zero dependencies. Works in Node, browsers, Deno,
          and edge runtimes. No API key required for read access.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            onClick={() => copy("npm install @smartmoney/sdk", "install")}
            className="flex items-center gap-2 rounded-lg border border-purple-400/40 bg-bg/60 px-4 py-2 font-mono text-sm text-purple-200 hover:bg-purple-500/10"
          >
            <span className="text-purple-400">$</span> npm install @smartmoney/sdk
            <span className="ml-2 text-[10px] text-muted">{copiedInstall ? "✓ copied" : "click to copy"}</span>
          </button>
          <Link href="/api-docs" className="text-sm text-muted hover:text-text">
            REST reference →
          </Link>
        </div>
      </div>

      {/* Features grid */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { t: "Zero deps", s: "no axios, no lodash — just fetch" },
          { t: "Edge-ready", s: "CF Workers, Vercel Edge" },
          { t: "Typed", s: "stable API contract types" },
          { t: "No key", s: "60 req/min/IP public access" }
        ].map((f) => (
          <div key={f.t} className="rounded-lg border border-border bg-panel/40 p-3">
            <div className="text-sm font-semibold text-text">{f.t}</div>
            <div className="mt-0.5 text-[11px] text-muted">{f.s}</div>
          </div>
        ))}
      </div>

      {/* Code examples */}
      <div>
        <div className="mb-3 flex flex-wrap gap-1.5">
          {EXAMPLES.map((ex, i) => (
            <button
              key={ex.label}
              onClick={() => setTab(i)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                tab === i
                  ? "bg-purple-500/20 text-purple-200"
                  : "border border-border text-muted hover:text-text"
              }`}
            >
              {ex.label}
            </button>
          ))}
        </div>
        <div className="relative rounded-xl border border-border bg-panel/40">
          <button
            onClick={() => copy(EXAMPLES[tab].code, "example")}
            className="absolute right-3 top-3 rounded-md border border-border bg-bg/80 px-2 py-1 text-[10px] font-bold uppercase tracking-widest text-muted hover:text-text"
          >
            {copiedExample ? "✓ copied" : "copy"}
          </button>
          <pre className="overflow-x-auto p-5 text-[12px] leading-relaxed text-text">
            <code>{EXAMPLES[tab].code}</code>
          </pre>
        </div>
      </div>

      {/* API surface table */}
      <div>
        <h2 className="text-xl font-semibold">API surface</h2>
        <div className="mt-3 overflow-hidden rounded-xl border border-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-panel/60 text-[10px] uppercase tracking-wider text-muted">
              <tr>
                <th className="px-4 py-2">Method</th>
                <th className="px-4 py-2">Returns</th>
                <th className="px-4 py-2">Description</th>
              </tr>
            </thead>
            <tbody className="text-text">
              <Row method="signals.list(params?)" returns="SignalListResponse" desc="Paginated signal feed with filters" />
              <Row method="signals.get(id)" returns="Signal | null" desc="Fetch a single signal by ID or token address" />
              <Row method="signals.iterate(params?)" returns="AsyncIterable<Signal>" desc="Auto-paginated async iterator" />
              <Row method="stats({ days })" returns="StatsResponse" desc="Aggregate hit rate, top calls, by-kind breakdown" />
              <Row method="backtest(params?)" returns="BacktestResponse" desc="Equal-weight portfolio replay over N days" />
              <Row method="health()" returns="{ status, pipeline }" desc="Live pipeline-health check" />
              <Row method="request<T>(path, init?)" returns="Promise<T>" desc="Escape hatch for any /api endpoint" />
            </tbody>
          </table>
        </div>
      </div>

      {/* Links */}
      <div className="grid gap-3 md:grid-cols-3">
        <CardLink
          href="https://github.com/Joederpz/smart-money-signals/tree/main/packages/sdk"
          title="View source on GitHub"
          sub="packages/sdk · MIT licensed"
          external
        />
        <CardLink href="/api-docs" title="REST API reference" sub="raw endpoints + curl examples" />
        <CardLink href="/status" title="System status" sub="live pipeline health" />
      </div>

      <div className="rounded-lg border border-amber-400/30 bg-amber-400/5 p-4 text-xs text-amber-200">
        <strong>Heads up:</strong> the SDK targets <code className="rounded bg-amber-400/10 px-1">/api/v1</code>. Stay on the latest
        minor version — the API contract is stable, but bug-fixes and new endpoints land regularly.
      </div>

      {/* Attribution requirement — same language as /api-docs for consistency */}
      <div className="rounded-lg border border-cyan-400/30 bg-cyan-400/5 p-4 text-xs text-cyan-100">
        <strong className="text-cyan-300">✱ Attribution required:</strong> if you redistribute any part of our payload,
        display <code className="rounded bg-bg/60 px-1 text-cyan-200">Powered by Smart Money Signals · Built on Birdeye Data API</code>{" "}
        in your app and link back to <a className="text-cyan-300 hover:underline" href="https://bds.birdeye.so" target="_blank" rel="noopener">bds.birdeye.so</a>.
        Token meta fields are point-in-time Birdeye snapshots; everything else is SMS-derived. Keeps us all on side with{" "}
        <a className="text-cyan-300 hover:underline" href="https://docs.birdeye.so/docs/terms" target="_blank" rel="noopener">Birdeye&apos;s ToS</a>.
      </div>
    </div>
  );
}

function Row({ method, returns, desc }: { method: string; returns: string; desc: string }) {
  return (
    <tr className="border-t border-border">
      <td className="px-4 py-3 font-mono text-[12px] text-purple-200">{method}</td>
      <td className="px-4 py-3 font-mono text-[11px] text-muted">{returns}</td>
      <td className="px-4 py-3 text-[12px]">{desc}</td>
    </tr>
  );
}

function CardLink({
  href,
  title,
  sub,
  external
}: {
  href: string;
  title: string;
  sub: string;
  external?: boolean;
}) {
  const cls = "block rounded-lg border border-border bg-panel/40 p-4 transition hover:border-accent/40 hover:bg-panel";
  if (external) {
    return (
      <a className={cls} href={href} target="_blank" rel="noopener">
        <div className="text-sm font-semibold text-text">{title} ↗</div>
        <div className="mt-0.5 text-[11px] text-muted">{sub}</div>
      </a>
    );
  }
  return (
    <Link href={href} className={cls}>
      <div className="text-sm font-semibold text-text">{title} →</div>
      <div className="mt-0.5 text-[11px] text-muted">{sub}</div>
    </Link>
  );
}
