"use client";
import { useEffect, useState } from "react";
import Link from "next/link";

type RotationItem = {
  address: string;
  symbol: string | null;
  volume: number;
  buyer_count: number;
  trade_count: number;
};

export function Rotation({ tokenAddress }: { tokenAddress: string }) {
  const [items, setItems] = useState<RotationItem[] | null>(null);
  const [count, setCount] = useState(0);

  useEffect(() => {
    fetch(`/api/rotation/${tokenAddress}`)
      .then((r) => r.json())
      .then((j) => {
        setItems(j.items || []);
        setCount(j.source_buyers || 0);
      })
      .catch(() => setItems([]));
  }, [tokenAddress]);

  if (items === null) {
    return (
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-4 text-lg font-semibold">Smart-money rotation</h2>
        <div className="text-sm text-muted">Loading…</div>
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-2 text-lg font-semibold">Smart-money rotation</h2>
        <div className="text-sm text-muted">No overlap with other tracked tokens yet.</div>
      </div>
    );
  }

  return (
    <div className="glass rounded-2xl p-6">
      <div className="mb-4 flex items-baseline justify-between">
        <h2 className="text-lg font-semibold">Smart-money rotation</h2>
        <span className="text-xs text-muted">where {count} buyers also placed money · 7d</span>
      </div>
      <ul className="space-y-2 text-sm">
        {items.map((it, i) => (
          <li key={i} className="flex items-center justify-between border-b border-border/50 pb-2">
            <Link href={`/token/${it.address}`} className="flex items-center gap-3 hover:text-accent">
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-panel2 text-xs font-mono">
                {i + 1}
              </span>
              <div>
                <span className="font-medium">${it.symbol || it.address.slice(0, 6)}</span>
                <div className="font-mono text-[10px] text-muted">
                  {it.address.slice(0, 8)}…{it.address.slice(-4)}
                </div>
              </div>
            </Link>
            <div className="text-right text-xs">
              <div className="font-mono text-text">
                {it.buyer_count} of {count} also bought
              </div>
              <div className="font-mono text-muted">${it.volume.toLocaleString()} vol</div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
