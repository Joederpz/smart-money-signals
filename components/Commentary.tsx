"use client";
import { useEffect, useState } from "react";

export function Commentary({ signalId }: { signalId: number }) {
  const [text, setText] = useState<string | null>(null);
  const [provider, setProvider] = useState<string | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    fetch(`/api/commentary/${signalId}`)
      .then((r) => r.json())
      .then((j) => {
        setText(j.commentary || null);
        setProvider(j.provider || null);
      })
      .catch(() => setErr(true));
  }, [signalId]);

  if (err) return null;

  return (
    <div className="glass relative overflow-hidden rounded-2xl p-6">
      <div
        className="pointer-events-none absolute inset-0 opacity-30"
        style={{ background: "radial-gradient(400px 200px at 100% 0%, rgba(124,92,255,0.2), transparent)" }}
      />
      <div className="relative">
        <div className="mb-2 flex items-center gap-2">
          <span className="rounded-md bg-accent/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-accent">
            AI Read
          </span>
          {provider && (
            <span className="text-[10px] text-muted">{provider}</span>
          )}
          {!text && <span className="text-xs text-muted">analyzing…</span>}
        </div>
        {text ? (
          <p className="text-sm leading-relaxed text-text">{text}</p>
        ) : (
          <div className="h-12 animate-pulse rounded-md bg-panel2" />
        )}
      </div>
    </div>
  );
}
