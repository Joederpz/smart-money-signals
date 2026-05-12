"use client";
import { useEffect, useState } from "react";

type LivePrice = {
  price: number | null;
  priceChange: { m5: number | null; h1: number | null; h6: number | null; h24: number | null };
  liquidity: number | null;
  marketCap: number | null;
  volume24h: number | null;
  symbol: string | null;
  ts: number;
};

/**
 * Live price tracker — polls /api/price-live/[address] every 30s and shows
 * current price + 24h change vs the entry signal's snapshot. Useful on
 * stealth signal pages where pump.fun pre-graduation tokens never get
 * Birdeye price tracking, so this is the only way to see if the call worked.
 */
export function LivePriceTracker({
  address,
  priceAtSignal,
  symbol
}: {
  address: string;
  priceAtSignal: number | null;
  symbol?: string | null;
}) {
  const [data, setData] = useState<LivePrice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"sse" | "polling">("sse");

  useEffect(() => {
    let alive = true;
    let es: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    // Map the relay's SSE payload to our LivePrice shape
    function applySse(payload: any) {
      if (!alive) return;
      setData({
        price: payload.price ?? null,
        priceChange: {
          m5: null,
          h1: payload.priceChange1h ?? null,
          h6: payload.priceChange6h ?? null,
          h24: payload.priceChange24h ?? null
        },
        liquidity: payload.liquidity ?? null,
        marketCap: payload.marketCap ?? null,
        volume24h: payload.volume24h ?? null,
        symbol: payload.symbol ?? null,
        ts: payload.ts ?? Date.now()
      });
      setError(null);
      setLoading(false);
    }

    // Try SSE first — sub-3s live updates from Hetzner relay
    try {
      es = new EventSource(`https://sms-stream.87-99-138-169.nip.io/price/${address}`);
      es.onmessage = (e) => {
        try {
          const payload = JSON.parse(e.data);
          if (payload.status) return; // "polling-started" or similar
          applySse(payload);
          setMode("sse");
        } catch {}
      };
      es.onerror = () => {
        // SSE failed — fall back to REST polling
        if (es) { es.close(); es = null; }
        if (!pollTimer) startPolling();
      };
    } catch {
      startPolling();
    }

    function startPolling() {
      setMode("polling");
      async function fetchPrice() {
        try {
          const res = await fetch(`/api/price-live/${address}`);
          const json = await res.json();
          if (!alive) return;
          if (json.ok) { setData(json); setError(null); }
          else setError(json.error || "fetch failed");
        } catch (e: any) {
          if (alive) setError(e.message || "network error");
        } finally {
          if (alive) setLoading(false);
        }
      }
      fetchPrice();
      pollTimer = setInterval(fetchPrice, 30000);
    }

    return () => {
      alive = false;
      if (es) es.close();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [address]);

  if (loading) {
    return (
      <div className="rounded-xl border border-border bg-panel/40 p-4 text-sm text-muted">
        Loading live price…
      </div>
    );
  }
  if (error || !data?.price) {
    return (
      <div className="rounded-xl border border-border bg-panel/40 p-4 text-sm text-muted">
        Live price unavailable {error ? `(${error})` : ""}
      </div>
    );
  }

  // Calculate return vs entry if we have a price at signal
  const returnVsEntry =
    priceAtSignal && priceAtSignal > 0 && data.price
      ? ((data.price - priceAtSignal) / priceAtSignal) * 100
      : null;

  function fmtUsd(v: number | null | undefined) {
    if (v == null) return "—";
    if (v < 0.0001) return `$${v.toExponential(3)}`;
    if (v < 1) return `$${v.toFixed(6)}`;
    if (v < 1000) return `$${v.toFixed(4)}`;
    return `$${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  }
  function fmtBig(v: number | null | undefined) {
    if (v == null) return "—";
    if (v >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
    if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
    if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
    return `$${v.toFixed(0)}`;
  }
  function fmtPct(v: number | null | undefined) {
    if (v == null) return "—";
    const sign = v > 0 ? "+" : "";
    return `${sign}${v.toFixed(1)}%`;
  }
  function pctClass(v: number | null | undefined) {
    if (v == null) return "text-muted";
    return v > 0 ? "text-green" : v < 0 ? "text-red" : "text-muted";
  }

  return (
    <div className="rounded-xl border border-cyan-400/30 bg-cyan-400/5 p-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-cyan-300 opacity-75"></span>
            <span className="relative inline-flex h-2 w-2 rounded-full bg-cyan-300"></span>
          </span>
          <span className="text-[10px] font-bold uppercase tracking-widest text-cyan-300">
            {mode === "sse" ? "Live · streaming" : "Live · DexScreener"}
          </span>
        </div>
        <span className="text-[10px] text-muted">{mode === "sse" ? "sub-3s SSE feed" : "refreshes every 30s"}</span>
      </div>

      {returnVsEntry != null && (
        <div className="mb-3">
          <div className="text-[10px] uppercase tracking-wider text-muted">Return vs entry</div>
          <div className={`font-mono text-3xl font-bold ${pctClass(returnVsEntry)}`}>
            {fmtPct(returnVsEntry)}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted">Current price</div>
          <div className="font-mono text-sm font-semibold">{fmtUsd(data.price)}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted">24h change</div>
          <div className={`font-mono text-sm font-semibold ${pctClass(data.priceChange.h24)}`}>
            {fmtPct(data.priceChange.h24)}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted">Liquidity</div>
          <div className="font-mono text-sm font-semibold">{fmtBig(data.liquidity)}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted">Market cap</div>
          <div className="font-mono text-sm font-semibold">{fmtBig(data.marketCap)}</div>
        </div>
      </div>

      {(data.priceChange.h1 != null || data.priceChange.h6 != null) && (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-cyan-400/20 pt-3 text-[11px]">
          {data.priceChange.h1 != null && (
            <span>
              <span className="text-muted">1h </span>
              <span className={`font-mono ${pctClass(data.priceChange.h1)}`}>{fmtPct(data.priceChange.h1)}</span>
            </span>
          )}
          {data.priceChange.h6 != null && (
            <span>
              <span className="text-muted">6h </span>
              <span className={`font-mono ${pctClass(data.priceChange.h6)}`}>{fmtPct(data.priceChange.h6)}</span>
            </span>
          )}
          {data.volume24h != null && (
            <span>
              <span className="text-muted">vol 24h </span>
              <span className="font-mono">{fmtBig(data.volume24h)}</span>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
