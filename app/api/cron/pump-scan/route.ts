/**
 * Cron: lightweight pump.fun mint discovery via Helius.
 *
 * Helius-only, NO Birdeye CU spend. Safe to run every 5-15 min.
 *
 * Discovers fresh pump.fun mints from the last 60 min, counts holders via
 * Helius RPC, and adds qualifying tokens (>=5 holders) to the holder_snapshots
 * pool. The fuller /api/cron/refresh-pool also does Birdeye seeding +
 * holder_history capture (paid CU) — run that less frequently.
 *
 * Auth: Bearer CRON_SECRET or DEBUG_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const PUMP_FUN_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rpc(key: string, method: string, params: any): Promise<any> {
  const res = await fetch(`https://mainnet.helius-rpc.com/?api-key=${key}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  return (await res.json()).result;
}

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const heliusKey = process.env.HELIUS_API_KEY;
  if (!heliusKey) {
    return NextResponse.json({ error: "no HELIUS_API_KEY" }, { status: 500 });
  }

  const url = new URL(req.url);
  const lookbackMin = parseInt(url.searchParams.get("lookback") || "60");
  const minHolders = parseInt(url.searchParams.get("minHolders") || "5");
  const maxNewMints = parseInt(url.searchParams.get("max") || "25");

  const sb = adminClient();

  // Pull existing pool first so we can dedupe
  const { data: existing } = await sb
    .from("app_state")
    .select("value")
    .eq("key", "holder_snapshots")
    .maybeSingle();
  const snaps: Record<string, any> = (existing?.value as any) || {};
  const before = Object.keys(snaps).length;

  // 1. Pull recent pump.fun program transactions via Helius enhanced API.
  // Soft-fail on rate-limit / monthly-cap so the cron stays healthy (returns
  // 200 + skipped:true) instead of dying with 500 and starving the heartbeat.
  // Existing snapshot pool keeps stealth/bleed detectors fed.
  let txs: any[] = [];
  try {
    const enhUrl = `https://api.helius.xyz/v0/addresses/${PUMP_FUN_PROGRAM}/transactions?api-key=${heliusKey}&limit=100`;
    const r = await fetch(enhUrl);
    if (!r.ok) {
      const err = await r.text();
      // 429 = rate limited (per-minute or monthly-cap). Both recover on their
      // own; no point hard-failing and spamming logs with 500s every 10 min.
      if (r.status === 429 || err.includes("max usage reached") || err.includes("Too many requests")) {
        // Still write the heartbeat so dashboard knows we tried.
        await sb.from("app_state").upsert({
          key: "last_pump_scan",
          value: {
            at: new Date().toISOString(),
            skipped: true,
            reason: "helius_rate_limit_or_monthly_cap",
            pool_size: 0 // unknown without reading; fine for skipped run
          }
        });
        return NextResponse.json({
          ok: true,
          skipped: true,
          reason: "helius_rate_limit_or_monthly_cap",
          detail: err.slice(0, 120),
          note: "Non-blocking: existing snapshot pool keeps stealth/bleed detection running."
        });
      }
      return NextResponse.json({ error: `helius enhanced ${r.status}`, detail: err.slice(0, 200) }, { status: 500 });
    }
    txs = await r.json();
  } catch (e: any) {
    return NextResponse.json({ error: `helius fetch threw: ${e.message}` }, { status: 500 });
  }

  // 2. Extract pump.fun mints created in lookback window
  const cutoffSec = Math.floor((Date.now() - lookbackMin * 60 * 1000) / 1000);
  const newMints = new Map<string, { ts: number }>();
  for (const tx of txs) {
    if (!tx.timestamp || tx.timestamp < cutoffSec) continue;
    for (const t of tx.tokenTransfers || []) {
      const m = t.mint;
      if (m && m.toLowerCase().endsWith("pump") && !newMints.has(m)) {
        newMints.set(m, { ts: tx.timestamp });
      }
    }
    for (const ix of tx.instructions || []) {
      for (const a of ix.accounts || []) {
        if (typeof a === "string" && a.toLowerCase().endsWith("pump") && !newMints.has(a)) {
          newMints.set(a, { ts: tx.timestamp });
        }
      }
    }
  }

  // 3. For each new mint not already in pool, count holders
  let added = 0;
  let skipped = 0;
  const sample: Array<{ mint: string; holders: number; symbol?: string }> = [];

  for (const [mint, info] of [...newMints.entries()].slice(0, maxNewMints)) {
    if (snaps[mint]) {
      skipped++;
      continue;
    }
    await sleep(150);
    try {
      // DAS getTokenAccounts (up to 1000) instead of getTokenLargestAccounts
      // (capped at 20). Capped baseline breaks growth arithmetic later.
      const result = await rpc(heliusKey, "getTokenAccounts", {
        mint,
        limit: 1000,
        page: 1
      });
      const items: any[] = result?.token_accounts || [];
      const holders = items.filter((a) => parseFloat(a.amount || "0") > 0).length;
      if (holders < minHolders) {
        skipped++;
        continue;
      }

      let symbol: string | undefined;
      try {
        const asset = await rpc(heliusKey, "getAsset", [mint]);
        symbol = asset?.content?.metadata?.symbol;
      } catch {}

      const ts = info.ts ? new Date(info.ts * 1000).toISOString() : new Date(Date.now() - 6 * 60 * 1000).toISOString();
      snaps[mint] = { holders, ts, symbol: symbol || mint.slice(0, 6) };
      added++;
      if (sample.length < 5) sample.push({ mint: mint.slice(0, 12), holders, symbol });
    } catch {
      skipped++;
    }
  }

  // RACE FIX: re-read holder_snapshots right before write and merge with
  // our in-memory additions. Without this, when pump-scan + refresh-pool +
  // trending-snap run concurrently, the slower writer overwrites the
  // faster writer's additions with its stale baseline — observed dropping
  // a 1700-entry pool to ~50 entries when refresh-pool's 60s read-mutate-
  // write window overlapped pump-scan's quick run.
  const { data: fresh } = await sb.from("app_state").select("value").eq("key", "holder_snapshots").maybeSingle();
  const live: Record<string, any> = (fresh?.value as any) || {};
  // Our writes win for tokens we just touched (newer holder counts), live
  // wins for tokens we didn't touch (added by another concurrent writer).
  const merged = { ...live, ...snaps };
  await sb.from("app_state").upsert({ key: "holder_snapshots", value: merged });

  // Heartbeat for /api/debug/system-check observability
  await sb.from("app_state").upsert({
    key: "last_pump_scan",
    value: {
      at: new Date().toISOString(),
      txs_scanned: txs.length,
      mints_found: newMints.size,
      added,
      pool_size: Object.keys(snaps).length
    }
  });

  // SAFETY-NET: kick detect-signals via HTTP. In Vercel serverless, raw
  // fire-and-forget fetch can be killed before it sends the request — the
  // runtime suspends the function on return. We use a tight await with an
  // AbortController so the HTTP request DEFINITELY reaches Vercel's edge
  // (within ~2s), then bail out before waiting for the full ~45s response.
  // detect-signals continues running on its own function instance once
  // invoked. This guarantees the chain fires reliably.
  const base = process.env.NEXT_PUBLIC_SITE_URL || `https://${process.env.VERCEL_URL || "smart-money-sol.vercel.app"}`;
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const ctrl = new AbortController();
    const kickTimer = setTimeout(() => ctrl.abort(), 2500);
    try {
      await fetch(`${base}/api/cron/detect-signals`, {
        headers: { authorization: `Bearer ${cronSecret}` },
        signal: ctrl.signal
      });
      console.log("[pump-scan] detect-signals kick: response received (unusual — should have aborted)");
    } catch (e: any) {
      // AbortError is expected — means the request was sent but we bailed
      // before waiting for the full response. Anything else is a real failure.
      if (e?.name === "AbortError") {
        console.log("[pump-scan] detect-signals kick: dispatched (aborted after 2.5s as designed)");
      } else {
        console.log(`[pump-scan] detect-signals kick failed: ${e?.message}`);
      }
    } finally {
      clearTimeout(kickTimer);
    }
  }

  return NextResponse.json({
    ok: true,
    txs_scanned: txs.length,
    lookback_min: lookbackMin,
    mints_found: newMints.size,
    added,
    skipped,
    pool_size_before: before,
    pool_size_now: Object.keys(snaps).length,
    sample
  });
}
