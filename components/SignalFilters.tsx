"use client";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useTransition } from "react";

type Filters = {
  minScore: number;
  risk: "all" | "safe" | "caution" | "risky";
  age: "1h" | "6h" | "24h" | "7d" | "all";
  sort: "recent" | "score" | "pnl" | "buyers";
  kind: "all" | "buy" | "sell" | "stealth" | "graduation" | "bleed";
};

const DEFAULTS: Filters = { minScore: 0, risk: "all", age: "all", sort: "recent", kind: "all" };

export function SignalFilters() {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const [pending, startTransition] = useTransition();

  const current: Filters = {
    minScore: parseInt(sp.get("minScore") || "0"),
    risk: (sp.get("risk") as any) || "all",
    age: (sp.get("age") as any) || "all",
    sort: (sp.get("sort") as any) || "recent",
    kind: (sp.get("kind") as any) || "all"
  };

  function update(patch: Partial<Filters>) {
    const next = { ...current, ...patch };
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(next)) {
      if (v && v !== (DEFAULTS as any)[k]) params.set(k, String(v));
    }
    const url = params.toString() ? `${path}?${params}` : path;
    startTransition(() => router.push(url, { scroll: false }));
  }

  const RISK_OPTS: Filters["risk"][] = ["all", "safe", "caution", "risky"];
  const AGE_OPTS: Filters["age"][] = ["1h", "6h", "24h", "7d", "all"];
  const SORT_OPTS: Filters["sort"][] = ["recent", "score", "buyers"];
  const KIND_OPTS: { v: Filters["kind"]; label: string }[] = [
    { v: "all", label: "all" },
    { v: "buy", label: "🚨 cluster" },
    { v: "stealth", label: "🦅 stealth" },
    { v: "bleed", label: "🩸 bleed" },
    { v: "graduation", label: "🎓 grad" },
    { v: "sell", label: "🔴 exit" }
  ];
  const SCORE_BUCKETS = [
    { label: "all", v: 0 },
    { label: "≥30", v: 30 },
    { label: "≥50", v: 50 },
    { label: "≥70", v: 70 }
  ];

  return (
    <div className={`glass flex flex-wrap items-center gap-3 rounded-xl p-3 text-xs ${pending ? "opacity-70" : ""}`}>
      <Group label="Kind">
        {KIND_OPTS.map((k) => (
          <Pill key={k.v} active={current.kind === k.v} onClick={() => update({ kind: k.v })}>
            {k.label}
          </Pill>
        ))}
      </Group>
      <Group label="Score">
        {SCORE_BUCKETS.map((s) => (
          <Pill key={s.v} active={current.minScore === s.v} onClick={() => update({ minScore: s.v })}>
            {s.label}
          </Pill>
        ))}
      </Group>
      <Group label="Risk">
        {RISK_OPTS.map((r) => (
          <Pill key={r} active={current.risk === r} onClick={() => update({ risk: r })}>
            {r}
          </Pill>
        ))}
      </Group>
      <Group label="Age">
        {AGE_OPTS.map((a) => (
          <Pill key={a} active={current.age === a} onClick={() => update({ age: a })}>
            {a}
          </Pill>
        ))}
      </Group>
      <Group label="Sort">
        {SORT_OPTS.map((s) => (
          <Pill key={s} active={current.sort === s} onClick={() => update({ sort: s })}>
            {s}
          </Pill>
        ))}
      </Group>
    </div>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-[10px] uppercase tracking-wider text-muted">{label}</span>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );
}

function Pill({
  children,
  active,
  onClick
}: {
  children: React.ReactNode;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-md px-2 py-1 transition ${
        active
          ? "bg-accent text-white"
          : "border border-border bg-panel text-muted hover:border-accent hover:text-text"
      }`}
    >
      {children}
    </button>
  );
}

