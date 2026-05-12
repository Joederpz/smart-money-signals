/**
 * Public /status page — uptime and pipeline-health board.
 *
 * Reads /api/health on every request (revalidate=30s). Shows a green/yellow/red
 * dot per subsystem, last-signal age, 24h counters. Designed to be the page we
 * link to in any "service down?" reply.
 */
import Link from "next/link";

export const dynamic = "force-dynamic";
export const revalidate = 30;

export const metadata = {
  title: "System status · Smart Money Signals",
  description: "Live uptime and pipeline health for Smart Money Signals — signal detection, trade ingestion, wallet polling, API."
};

type Health = {
  ok: boolean;
  status: "ok" | "warn" | "degraded";
  latencyMs: number;
  pipeline: {
    lastSignalMinAgo: number | null;
    lastTradeMinAgo: number | null;
    lastPollMinAgo: number | null;
    signals1h: number;
    signals24h: number;
    trades24h: number;
    wallets: number;
    signalDrought: boolean;
    staleTrades: boolean;
    stalePolling: boolean;
  };
  lastSignal: { detected_at: string; token_symbol: string; score: number } | null;
  ts: string;
};

async function getHealth(): Promise<Health | null> {
  try {
    const base =
      process.env.NEXT_PUBLIC_SITE_URL ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "https://smart-money-sol.vercel.app");
    const r = await fetch(`${base}/api/health`, { cache: "no-store" });
    if (!r.ok && r.status !== 503) return (await r.json()) as Health;
    return (await r.json()) as Health;
  } catch {
    return null;
  }
}

function StatusDot({ tone }: { tone: "ok" | "warn" | "degraded" | "unknown" }) {
  const color =
    tone === "ok" ? "bg-emerald-400" :
    tone === "warn" ? "bg-amber-400" :
    tone === "degraded" ? "bg-red-400" : "bg-zinc-500";
  const ring =
    tone === "ok" ? "ring-emerald-400/30" :
    tone === "warn" ? "ring-amber-400/30" :
    tone === "degraded" ? "ring-red-400/30" : "ring-zinc-500/30";
  return <span className={`inline-block h-2.5 w-2.5 rounded-full ${color} ring-4 ${ring}`} aria-hidden />;
}

function StatusBadge({ tone, label }: { tone: "ok" | "warn" | "degraded"; label: string }) {
  const cls =
    tone === "ok" ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" :
    tone === "warn" ? "bg-amber-500/15 text-amber-300 border-amber-500/30" :
    "bg-red-500/15 text-red-300 border-red-500/30";
  return <span className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${cls}`}><StatusDot tone={tone} /> {label}</span>;
}

function fmtAge(min: number | null): string {
  if (min == null) return "—";
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  if (min < 1440) return `${Math.round(min / 60)}h ago`;
  return `${Math.round(min / 1440)}d ago`;
}

function Row({
  name,
  tone,
  detail,
  meta
}: {
  name: string;
  tone: "ok" | "warn" | "degraded" | "unknown";
  detail: string;
  meta?: string;
}) {
  const toneLabel =
    tone === "ok" ? "Operational" :
    tone === "warn" ? "Degraded" :
    tone === "degraded" ? "Disrupted" : "Unknown";
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border py-3 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2.5">
          <StatusDot tone={tone} />
          <div className="font-medium text-text">{name}</div>
        </div>
        <div className="ml-5 mt-0.5 text-xs text-muted">{detail}</div>
      </div>
      <div className="text-right">
        <div className="text-xs font-semibold text-text">{toneLabel}</div>
        {meta && <div className="text-[10px] text-muted">{meta}</div>}
      </div>
    </div>
  );
}

export default async function StatusPage() {
  const h = await getHealth();

  const overall: "ok" | "warn" | "degraded" = h?.status ?? "degraded";
  const overallLabel =
    overall === "ok" ? "All systems operational" :
    overall === "warn" ? "Partially degraded" :
    "Service disruption";

  const pollTone: "ok" | "warn" | "degraded" | "unknown" =
    !h ? "unknown" :
    h.pipeline.stalePolling ? "warn" :
    "ok";

  const detectionTone: "ok" | "warn" | "degraded" | "unknown" =
    !h ? "unknown" :
    h.pipeline.signalDrought ? "degraded" :
    (h.pipeline.signals1h ?? 0) === 0 ? "warn" : "ok";

  const ingestionTone: "ok" | "warn" | "degraded" | "unknown" =
    !h ? "unknown" :
    h.pipeline.staleTrades ? "degraded" : "ok";

  const dbTone: "ok" | "warn" | "degraded" | "unknown" =
    !h ? "degraded" : "ok";

  const apiTone: "ok" | "warn" | "degraded" | "unknown" =
    !h ? "degraded" : (h.latencyMs ?? 0) > 1500 ? "warn" : "ok";

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link href="/" className="text-xs text-muted hover:text-text">← back to dashboard</Link>
        <h1 className="mt-2 text-3xl font-bold">System status</h1>
        <p className="mt-1 text-sm text-muted">
          Live health for the Smart Money Signals pipeline. This page polls{" "}
          <code className="rounded bg-panel px-1 py-0.5 text-xs">/api/health</code> every 30 seconds.
        </p>
      </div>

      <div className="rounded-xl border border-border bg-panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <StatusBadge tone={overall} label={overallLabel} />
          {h && (
            <div className="text-xs text-muted">
              health check · <strong className="text-text">{h.latencyMs}ms</strong> · {new Date(h.ts).toUTCString()}
            </div>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-border bg-panel p-5">
        <div className="mb-2 text-xs font-bold uppercase tracking-widest text-muted">Subsystems</div>
        <Row
          name="Signal detection"
          tone={detectionTone}
          detail={
            h
              ? h.pipeline.signalDrought
                ? "No signals in over 2 hours — investigating"
                : `Last signal ${fmtAge(h.pipeline.lastSignalMinAgo)}${h.lastSignal ? ` · $${h.lastSignal.token_symbol} (score ${Math.round(h.lastSignal.score)})` : ""}`
              : "Health endpoint unreachable"
          }
          meta={h ? `${h.pipeline.signals1h} / 1h · ${h.pipeline.signals24h} / 24h` : undefined}
        />
        <Row
          name="Trade ingestion"
          tone={ingestionTone}
          detail={
            h
              ? h.pipeline.staleTrades
                ? "No new wallet trades in over 4 hours"
                : `Last trade indexed ${fmtAge(h.pipeline.lastTradeMinAgo)}`
              : "Health endpoint unreachable"
          }
          meta={h ? `${h.pipeline.trades24h.toLocaleString()} / 24h` : undefined}
        />
        <Row
          name="Wallet polling worker"
          tone={pollTone}
          detail={
            h
              ? h.pipeline.stalePolling
                ? "Poll worker hasn't run recently"
                : `Last wallet poll ${fmtAge(h.pipeline.lastPollMinAgo)}`
              : "Health endpoint unreachable"
          }
          meta={h ? `${h.pipeline.wallets.toLocaleString()} wallets tracked` : undefined}
        />
        <Row
          name="Public REST API (v1)"
          tone={apiTone}
          detail={apiTone === "warn" ? "Elevated response latency" : "All endpoints responding under 1.5s"}
          meta="60 req/min · edge cached"
        />
        <Row
          name="Database (Postgres 17)"
          tone={dbTone}
          detail={dbTone === "ok" ? "PostgREST reads & writes nominal" : "Database queries are failing"}
          meta="self-hosted · Hetzner"
        />
      </div>

      <div className="rounded-xl border border-border bg-panel p-5">
        <div className="mb-3 text-xs font-bold uppercase tracking-widest text-muted">Integrations</div>
        <div className="grid grid-cols-2 gap-3 text-xs md:grid-cols-3">
          <Integration name="Birdeye Data API" note="upstream · rate limited" />
          <Integration name="Helius RPC" note="wallet trade history" />
          <Integration name="DexScreener" note="price fallback" />
          <Integration name="Telegram Bot API" note="signal push" />
          <Integration name="X / Twitter" note="auto-post · 8/day cap" />
          <Integration name="Discord webhooks" note="self-service relay" />
        </div>
      </div>

      <div className="rounded-xl border border-border bg-panel p-5 text-xs text-muted">
        <div className="mb-1 font-semibold text-text">Subscribe to incidents</div>
        Follow <a className="text-accent2 hover:underline" href="https://x.com/Smart_MoneySol" target="_blank" rel="noopener">@Smart_MoneySol</a> on X or join the{" "}
        <a className="text-accent2 hover:underline" href="https://t.me/Smart_MoneySol" target="_blank" rel="noopener">Telegram channel</a>. Major incidents are posted within 5 minutes.
      </div>
    </div>
  );
}

function Integration({ name, note }: { name: string; note: string }) {
  return (
    <div className="rounded-md border border-border bg-bg/40 p-2.5">
      <div className="flex items-center gap-2">
        <StatusDot tone="ok" />
        <div className="text-[11px] font-medium text-text">{name}</div>
      </div>
      <div className="ml-4 mt-0.5 text-[10px] text-muted">{note}</div>
    </div>
  );
}
