"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";

type FreshSignal = {
  id: number;
  token_symbol: string | null;
  token_address: string;
  score: number;
};

// Tiny embedded chime — short sine pulse, base64-encoded WAV (≈2KB).
const CHIME_DATA_URL =
  "data:audio/wav;base64,UklGRoQDAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YWADAAAAAAA/Ao0Es/jM7uIBoQQAAOj7gQc3+J3nDhI4Bi3z9OkOFt8FW/t5ATD/tfSm9hsLngRP9ULxzgcICc78SfOl/RIO7fvE9PT/PgRr/wD+8AAdAQ7+jgCpAOH/RAAAAAAAfP+8/3oAOQDQ/8r/PgB+AC0A8//z/zEAQwD9/9z/CgAdAA8AAQAAAAQAAQD8//7/AwACAP//AAACAAEAAAAAAAEAAQAAAP//AAAAAAAAAAA=";

function useChime() {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const a = new Audio(CHIME_DATA_URL);
    a.volume = 0.4;
    ref.current = a;
  }, []);
  return () => {
    try {
      ref.current?.play().catch(() => {});
    } catch {}
  };
}

export function LiveSignalsBanner() {
  const [fresh, setFresh] = useState<FreshSignal[]>([]);
  const [muted, setMuted] = useState(false);
  const playChime = useChime();

  useEffect(() => {
    const m = localStorage.getItem("sms-muted") === "1";
    setMuted(m);
  }, []);

  useEffect(() => {
    const es = new EventSource("/api/signals/stream");
    es.addEventListener("signal", (e: MessageEvent) => {
      try {
        const sig = JSON.parse(e.data);
        setFresh((prev) => {
          const next = [sig, ...prev].slice(0, 3);
          const count = next.length;
          document.title = count > 0 ? `(${count}) Smart Money Signals` : "Smart Money Signals";
          return next;
        });
        if (!muted && sig.score >= 50) playChime();
      } catch {}
    });
    es.onerror = () => es.close();
    return () => {
      es.close();
      document.title = "Smart Money Signals";
    };
  }, [muted, playChime]);

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    localStorage.setItem("sms-muted", next ? "1" : "0");
  }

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
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={toggleMute}
            title={muted ? "Sound off — click to enable" : "Sound on — click to mute"}
            className="rounded-md border border-border bg-panel/50 px-2 py-1 text-xs hover:border-accent"
          >
            {muted ? "🔇" : "🔔"}
          </button>
          <button
            onClick={() => window.location.reload()}
            className="rounded-md bg-accent px-3 py-1 text-xs font-semibold text-white hover:opacity-90"
          >
            Refresh
          </button>
        </div>
      </div>
    </div>
  );
}
