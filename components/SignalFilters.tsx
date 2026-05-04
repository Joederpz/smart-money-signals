"use client";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useTransition } from "react";

type Filters = {
  minScore: number;
  risk: "all" | "safe" | "caution" | "risky";
  age: "1h" | "6h" | "24h" | "7d" | "all";
  sort: "recent" | "score" | "pnl" | "buyers";
};

const DEFAULTS: Filters = { minScore: 0, risk: "all", age: "all", sort: "recent" };

export function SignalFilters() {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const [pending, startTransition] = useTransition();

  const current: Filters = {
    minScore: parseInt(sp.get("minScore") || "0"),
    risk: (sp.get("risk") as any) || "all",
    age: (sp.get("age") as any) || "all",
    sort: (sp.get("sort") as any) || "recent"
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
  const SCORE_BUCKETS = [
    { label: "all", v: 0 },
    { label: "≥30", v: 30 },
    { label: "≥50", v: 50 },
    { label: "≥70", v: 70 }
  ];

  return (
    <div className={`glass flex flex-wrap items-center gap-3 rounded-xl p-3 text-xs ${pending ? "opacity-70" : ""}`}>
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

export function applyFilters<
  T extends {
    score: number;
    detected_at: string;
    pnl_pct: number | null;
    buyer_count: number;
    meta: any;
  }
>(signals: T[], sp: URLSearchParams): T[] {
  const minScore = parseInt(sp.get("minScore") || "0");
  const risk = sp.get("risk") || "all";
  const age = sp.get("age") || "all";
  const sort = sp.get("sort") || "recent";

  const ageMs: Record<string, number> = {
    "1h": 3600e3,
    "6h": 6 * 3600e3,
    "24h": 24 * 3600e3,
    "7d": 7 * 24 * 3600e3
  };

  let out = signals.filter((s) => s.score >= minScore);
  if (age in ageMs) {
    const cutoff = Date.now() - ageMs[age];
    out = out.filter((s) => new Date(s.detected_at).getTime() >= cutoff);
  }
  if (risk !== "all") {
    out = out.filter((s) => {
      // re-derive a tier from meta
      const liq = s.meta?.liquidity || 0;
      const top = s.meta?.topHolderPct || 0;
      let r: string = "safe";
      if (liq < 1000 || top >= 90) r = "risky";
      else if (liq < 50000 || top >= 50) r = "caution";
      return r === risk;
    });
  }
  switch (sort) {
    case "score":
      out.sort((a, b) => b.score - a.score);
      break;
    case "buyers":
      out.sort((a, b) => b.buyer_count - a.buyer_count);
      break;
    case "pnl":
      out.sort((a, b) => (b.pnl_pct || 0) - (a.pnl_pct || 0));
      break;
    default:
      out.sort((a, b) => new Date(b.detected_at).getTime() - new Date(a.detected_at).getTime());
  }
  return out;
}
