"use client";
import { useEffect, useState } from "react";
import Link from "next/link";

type TickerItem = {
  wallet: string;
  wallet_label: string | null;
  wallet_rank: number | null;
  side: "buy" | "sell" | "graduated";
  token_address: string;
  token_symbol: string | null;
  volume_usd: number;
  block_time: string;
  signal_id?: number; // present on graduation events so we can link to /signal/[id]
};

export function LiveTicker({ items: initial }: { items: TickerItem[] }) {
  const [items, setItems] = useState(initial);

  useEffect(() => {
    const id = setInterval(async () => {
      try {
        const res = await fetch("/api/activity");
        if (res.ok) {
          const j = await res.json();
          if (j.items) setItems(j.items);
        }
      } catch {}
    }, 15000);
    return () => clearInterval(id);
  }, []);

  // Defense in depth — even if /api/activity slips an address-slice row through,
  // never render a row whose "symbol" is just a slice of the address.
  const cleaned = items.filter((it) => {
    if (!it.token_symbol) return false;
    if (it.token_address?.toLowerCase().startsWith(it.token_symbol.toLowerCase()) && it.token_symbol.length <= 8) return false;
    return true;
  });
  if (!cleaned.length) return null;

  // Duplicate for seamless infinite scroll
  const loop = [...cleaned, ...cleaned];

  return (
    <div className="glass relative overflow-hidden rounded-xl">
      <div className="absolute left-0 top-0 z-10 flex h-full items-center bg-gradient-to-r from-bg to-transparent px-4">
        <span className="flex items-center gap-2 rounded-full bg-green/10 px-3 py-1 text-xs font-semibold text-green">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green opacity-75"></span>
            <span className="relative inline-flex h-2 w-2 rounded-full bg-green"></span>
          </span>
          LIVE
        </span>
      </div>
      <div className="ml-24 flex animate-scroll gap-6 py-3 pr-6 text-sm whitespace-nowrap">
        {loop.map((it, i) =>
          it.side === "graduated" ? (
            <Link
              key={i}
              href={it.signal_id ? `/signal/${it.signal_id}` : `/token/${it.token_address}`}
              className="flex shrink-0 items-center gap-2 rounded-full border border-purple-400/30 bg-purple-400/10 px-2.5 py-0.5 text-purple-300 hover:border-purple-400/60"
            >
              <span>🎓</span>
              <span className="font-semibold">${it.token_symbol || it.token_address.slice(0, 6)}</span>
              <span className="text-purple-400/70">graduated</span>
              <span className="text-purple-400/70">·</span>
              <span className="font-mono text-purple-400/70">
                ${Math.round(it.volume_usd || 0).toLocaleString()} liq
              </span>
            </Link>
          ) : (
            <Link
              key={i}
              href={`/token/${it.token_address}`}
              className="flex shrink-0 items-center gap-2 hover:text-accent"
            >
              <span className={it.side === "buy" ? "text-green" : "text-red"}>
                {it.side === "buy" ? "▲" : "▼"}
              </span>
              <span className="font-medium">{it.wallet_label || `Wallet #${it.wallet_rank || "?"}`}</span>
              <span className="text-muted">{it.side === "buy" ? "bought" : "sold"}</span>
              <span className="font-semibold">${it.token_symbol || it.token_address.slice(0, 6)}</span>
              <span className="text-muted">·</span>
              <span className="font-mono text-muted">${Math.round(it.volume_usd || 0).toLocaleString()}</span>
            </Link>
          )
        )}
      </div>
    </div>
  );
}
