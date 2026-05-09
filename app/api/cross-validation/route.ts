/**
 * Cross-validation patterns: tokens where stealth and cluster signals
 * fired in sequence on the same token. Used by:
 *  - Home page UI section
 *  - Watcher that pings on new stealth→cluster ('killer Sprint 3 proof')
 *
 * Public endpoint — read-only summary, no auth required.
 */
import { NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const revalidate = 60;

export async function GET() {
  const sb = publicClient();
  if (!sb) return NextResponse.json({ stealthToCluster: [], clusterToStealth: [] });

  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await sb
    .from("signals")
    .select("id, kind, token_address, token_symbol, detected_at, score, buyer_count, meta")
    .gte("detected_at", since)
    .order("detected_at", { ascending: true });
  if (!data) return NextResponse.json({ stealthToCluster: [], clusterToStealth: [] });

  const byToken: Record<string, any[]> = {};
  for (const s of data as any[]) {
    if (!s.token_address) continue;
    (byToken[s.token_address] = byToken[s.token_address] || []).push(s);
  }

  type Pair = {
    stealth: { id: number; symbol: string | null; detected_at: string; growth_pct: number | null };
    cluster: { id: number; symbol: string | null; detected_at: string; buyer_count: number };
    leadMinutes: number;
  };
  const stealthToCluster: Pair[] = [];
  const clusterToStealth: Pair[] = [];

  for (const sigs of Object.values(byToken)) {
    if (sigs.length < 2) continue;
    const stealthSigs = sigs.filter((s: any) => s.kind === "stealth");
    const clusterSigs = sigs.filter((s: any) => s.kind === "buy");
    if (!stealthSigs.length || !clusterSigs.length) continue;

    const earliestStealth = stealthSigs[0];
    for (const c of clusterSigs) {
      if (c.detected_at > earliestStealth.detected_at) {
        const lead = (new Date(c.detected_at).getTime() - new Date(earliestStealth.detected_at).getTime()) / 60000;
        stealthToCluster.push({
          stealth: {
            id: earliestStealth.id,
            symbol: earliestStealth.token_symbol,
            detected_at: earliestStealth.detected_at,
            growth_pct: earliestStealth.meta?.stealthGrowthPct ?? null
          },
          cluster: {
            id: c.id,
            symbol: c.token_symbol,
            detected_at: c.detected_at,
            buyer_count: c.buyer_count || 0
          },
          leadMinutes: lead
        });
        break;
      }
    }
    const earliestCluster = clusterSigs[0];
    for (const s of stealthSigs) {
      if (s.detected_at > earliestCluster.detected_at) {
        const lead = (new Date(s.detected_at).getTime() - new Date(earliestCluster.detected_at).getTime()) / 60000;
        clusterToStealth.push({
          stealth: {
            id: s.id,
            symbol: s.token_symbol,
            detected_at: s.detected_at,
            growth_pct: s.meta?.stealthGrowthPct ?? null
          },
          cluster: {
            id: earliestCluster.id,
            symbol: earliestCluster.token_symbol,
            detected_at: earliestCluster.detected_at,
            buyer_count: earliestCluster.buyer_count || 0
          },
          leadMinutes: lead
        });
        break;
      }
    }
  }

  stealthToCluster.sort((a, b) => b.cluster.detected_at.localeCompare(a.cluster.detected_at));
  clusterToStealth.sort((a, b) => b.stealth.detected_at.localeCompare(a.stealth.detected_at));

  return NextResponse.json({
    stealthToCluster,
    clusterToStealth,
    counts: {
      stealthToCluster: stealthToCluster.length,
      clusterToStealth: clusterToStealth.length
    }
  });
}
