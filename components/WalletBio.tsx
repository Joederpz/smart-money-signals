"use client";
import { useEffect, useState } from "react";

export function WalletBio({ address }: { address: string }) {
  const [bio, setBio] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/wallet/${address}/bio`)
      .then((r) => r.json())
      .then((j) => setBio(j.bio || null))
      .catch(() => {});
  }, [address]);

  if (!bio) return null;

  return (
    <div className="glass relative overflow-hidden rounded-2xl p-5">
      <div
        className="pointer-events-none absolute inset-0 opacity-30"
        style={{
          background: "radial-gradient(400px 200px at 100% 0%, rgba(34,211,238,0.18), transparent)"
        }}
      />
      <div className="relative">
        <div className="mb-2 flex items-center gap-2">
          <span className="rounded-md bg-accent2/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-accent2">
            AI Profile
          </span>
        </div>
        <p className="text-sm leading-relaxed text-text">{bio}</p>
      </div>
    </div>
  );
}
