"use client";
import { useEffect, useState } from "react";
import Link from "next/link";

type FreshSignal = {
  id: number;
  token_symbol: string | null;
  token_address: string;
  score: number;
};

export function LiveSignalsBanner() {
  const [fresh, setFresh] = useState<FreshSignal[]>([]);

  useEffect(() => {
    const es = new EventSource("/api/signals/stream");
    es.addEventListener("signal", (e: MessageEvent) => {
      try {
        const sig = JSON.parse(e.data);
        setFresh((prev) => [sig, ...prev].slice(0, 3));
      } catch {}
    });
    es.onerror = () => es.close();
    return () => es.close();
  }, []);

  if (!fresh.length) return null;

  return (
    <div className="glass animate-pulse2 rounded-xl border-accent/30 bg-accent/5 p-4">
      <div className="flex items-center gap-3">
        <span className="rounded-full bg-accent/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-accent">
          NEW
        </span>
        <span className="text-sm">
          {fresh.length} fresh {fresh.length === 1 ? "signal" : "signals"} just fired:{" "}
          {fresh.map((s, i) => (
            <span key={s.id}>
              <Link href={`/signal/${s.id}`} className="font-bold hover:text-accent">
                ${s.token_symbol || s.token_address.slice(0, 6)}
              </Link>
              <span className="text-muted"> ({Math.round(s.score)})</span>
              {i < fresh.length - 1 ? ", " : ""}
            </span>
          ))}
        </span>
        <button
          onClick={() => window.location.reload()}
          className="ml-auto rounded-md bg-accent px-3 py-1 text-xs font-semibold text-white hover:opacity-90"
        >
          Refresh
        </button>
      </div>
    </div>
  );
}
