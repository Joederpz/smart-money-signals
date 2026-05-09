/**
 * Server-safe signal filter logic. Mirrored from the SignalFilters component.
 */

export function applyFilters<
  T extends {
    score: number;
    detected_at: string;
    pnl_pct: number | null;
    buyer_count: number;
    meta: any;
    kind?: string | null;
  }
>(signals: T[], sp: URLSearchParams): T[] {
  const minScore = parseInt(sp.get("minScore") || "0");
  const risk = sp.get("risk") || "all";
  const age = sp.get("age") || "all";
  const sort = sp.get("sort") || "recent";
  const kind = sp.get("kind") || "all";

  const ageMs: Record<string, number> = {
    "1h": 3600e3,
    "6h": 6 * 3600e3,
    "24h": 24 * 3600e3,
    "7d": 7 * 24 * 3600e3
  };

  let out = signals.filter((s) => s.score >= minScore);
  if (kind !== "all") {
    // 'buy' = legacy default-when-null too
    out = out.filter((s) => (s.kind || "buy") === kind);
  }
  if (age in ageMs) {
    const cutoff = Date.now() - ageMs[age];
    out = out.filter((s) => new Date(s.detected_at).getTime() >= cutoff);
  }
  if (risk !== "all") {
    out = out.filter((s) => {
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
