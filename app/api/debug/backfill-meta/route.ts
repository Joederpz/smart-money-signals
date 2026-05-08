/**
 * POST /api/debug/backfill-meta
 *
 * Re-queries Birdeye for every signal that has null token_symbol or null
 * token_name and updates the row. Used after Birdeye CU exhaustion left
 * a batch of signals with empty fields.
 *
 * Body: { dryRun?: boolean, limit?: number }  defaults: dryRun=false, limit=100
 *
 * Protected by DEBUG_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { safeTokenOverview, tokenHolders } from "@/lib/birdeye";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!debugOk) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const dryRun = body.dryRun === true;
  const limit = Math.min(body.limit || 100, 500);

  const sb = adminClient();

  // Find signals needing meta backfill: any of:
  // - token_symbol is null
  // - token_name is null
  // - meta has no liquidity (failed Birdeye lookup at signal-create time)
  // - token_symbol == address-prefix (fallback when Birdeye returned null)
  const { data: rawSignals } = await sb
    .from("signals")
    .select("id, token_address, token_symbol, token_name, meta")
    .order("id", { ascending: false })
    .limit(limit * 3); // pull more then filter

  const signals = (rawSignals || []).filter((s: any) => {
    if (!s.token_symbol || !s.token_name) return true;
    if (!s.meta?.liquidity) return true;
    // address-prefix fallback case (e.g. "2KRj" from "2KRjCQUe...")
    if (s.token_symbol && s.token_address?.startsWith(s.token_symbol)) return true;
    return false;
  }).slice(0, limit);

  if (!signals || signals.length === 0) {
    return NextResponse.json({ ok: true, message: "No empty signals to backfill", count: 0 });
  }

  // Group by token address — many signals share addresses, only fetch once
  const uniqueAddrs = Array.from(new Set(signals.map((s: any) => s.token_address)));

  const metaCache: Record<string, any> = {};
  const fetchLog: any[] = [];

  for (const addr of uniqueAddrs) {
    try {
      const meta = await safeTokenOverview(addr).catch(() => null);
      // Also re-fetch holder data for rug check
      let topHolderPct: number | null = null;
      try {
        const h = await tokenHolders(addr, 10);
        const top = h.items.slice(0, 10).reduce((s, x) => s + (x.uiAmount || 0), 0);
        const total = h.items.reduce((s, x) => s + (x.uiAmount || 0), 0);
        topHolderPct = total > 0 ? (top / total) * 100 : null;
      } catch {}
      metaCache[addr] = { meta, topHolderPct };
      fetchLog.push({
        addr: addr.slice(0, 14),
        ok: !!meta,
        symbol: meta?.symbol,
        liq: meta?.liquidity
      });
      // Rate limit: 1.5s between Birdeye calls
      await new Promise((r) => setTimeout(r, 1500));
    } catch (e: any) {
      fetchLog.push({ addr: addr.slice(0, 14), ok: false, error: e?.message });
      metaCache[addr] = { meta: null, topHolderPct: null };
    }
  }

  if (dryRun) {
    return NextResponse.json({
      ok: true,
      dryRun: true,
      foundEmpty: signals.length,
      uniqueTokens: uniqueAddrs.length,
      sampleFetches: fetchLog.slice(0, 10),
      successRate: `${fetchLog.filter((f) => f.ok).length}/${fetchLog.length}`
    });
  }

  // Update each signal with fresh meta
  let updated = 0;
  let skipped = 0;
  for (const sig of signals) {
    const cached = metaCache[sig.token_address];
    if (!cached?.meta) {
      skipped += 1;
      continue;
    }
    const newMeta = {
      ...(sig.meta || {}),
      liquidity: cached.meta.liquidity,
      marketCap: cached.meta.marketCap,
      v24hUSD: cached.meta.v24hUSD,
      priceChange24h: cached.meta.priceChange24hPercent,
      topHolderPct: cached.topHolderPct
    };
    const { error } = await sb
      .from("signals")
      .update({
        token_symbol: cached.meta.symbol,
        token_name: cached.meta.name,
        meta: newMeta
      })
      .eq("id", sig.id);
    if (!error) updated += 1;
  }

  return NextResponse.json({
    ok: true,
    foundEmpty: signals.length,
    uniqueTokens: uniqueAddrs.length,
    updated,
    skipped,
    successRate: `${fetchLog.filter((f) => f.ok).length}/${fetchLog.length}`
  });
}
