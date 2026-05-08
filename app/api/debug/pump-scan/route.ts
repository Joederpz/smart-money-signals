/**
 * Pump.fun fresh-token scanner via Helius.
 *
 * Goal: discover brand-new pump.fun mints (last 30-60 min), count their
 * current holders, and inject them into the holder_snapshots pool. The
 * stealth detector then watches them — fresh launches typically grow
 * 5-20% in holders within their first hour, ideal for stealth qualification.
 *
 * Approach (Helius-only, no Birdeye CU spend):
 *   1. getSignaturesForAddress on pump.fun program → recent transactions
 *   2. Get parsed transactions via Helius enhanced API to find token creations
 *   3. For each new mint, count holders via getTokenLargestAccounts
 *      (returns top 20, but >5 in non-zero balances = healthy enough)
 *   4. Inject into snapshot pool
 *
 * Auth: Bearer DEBUG_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

const PUMP_FUN_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const HELIUS_RPC = (key: string) => `https://mainnet.helius-rpc.com/?api-key=${key}`;
const HELIUS_ENHANCED = (key: string, addr: string) =>
  `https://api.helius.xyz/v0/addresses/${addr}/transactions?api-key=${key}&limit=100`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rpc(key: string, method: string, params: any[]): Promise<any> {
  const res = await fetch(HELIUS_RPC(key), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  const json = await res.json();
  return json.result;
}

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!process.env.DEBUG_KEY || auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const heliusKey = process.env.HELIUS_API_KEY;
  if (!heliusKey) return NextResponse.json({ error: "no helius key" }, { status: 500 });

  const url = new URL(req.url);
  const lookbackMin = parseInt(url.searchParams.get("lookback") || "60");
  const minHolders = parseInt(url.searchParams.get("minHolders") || "5");

  // 1. Get parsed pump.fun transactions
  const enhUrl = HELIUS_ENHANCED(heliusKey, PUMP_FUN_PROGRAM);
  let txs: any[] = [];
  try {
    const r = await fetch(enhUrl);
    if (!r.ok) {
      const err = await r.text();
      return NextResponse.json({ error: `Helius enhanced fetch failed ${r.status}`, detail: err.slice(0, 300) }, { status: 500 });
    }
    txs = await r.json();
  } catch (e: any) {
    return NextResponse.json({ error: `Helius fetch threw: ${e.message}` }, { status: 500 });
  }

  // 2. Find new-mint transactions in lookback window
  const cutoffSec = Math.floor((Date.now() - lookbackMin * 60 * 1000) / 1000);
  const newMints = new Map<string, { ts: number; signature: string; symbol?: string }>();

  for (const tx of txs) {
    if (!tx.timestamp || tx.timestamp < cutoffSec) continue;

    // Pump.fun token creation: find tokenTransfers where mint appears as a destination
    // and the source is the pump.fun bonding-curve creator. Look for InitializeMint
    // ix or first-ever transfer from program.
    const transfers = tx.tokenTransfers || [];
    for (const t of transfers) {
      const mint = t.mint;
      if (!mint || mint.length < 30) continue;
      // Pump.fun mints by convention end in "pump"
      if (!mint.toLowerCase().endsWith("pump")) continue;
      if (newMints.has(mint)) continue;
      newMints.set(mint, { ts: tx.timestamp, signature: tx.signature });
    }

    // Also scan instructions for create-token patterns
    for (const ix of tx.instructions || []) {
      const accounts: string[] = ix.accounts || [];
      for (const a of accounts) {
        if (typeof a !== "string") continue;
        if (a.toLowerCase().endsWith("pump") && !newMints.has(a)) {
          newMints.set(a, { ts: tx.timestamp, signature: tx.signature });
        }
      }
    }
  }

  if (newMints.size === 0) {
    return NextResponse.json({
      ok: true,
      txs_scanned: txs.length,
      lookback_min: lookbackMin,
      mints_found: 0,
      added: 0,
      hint: "No pump.fun mints in lookback. Try larger ?lookback=120 or check Helius enhanced endpoint."
    });
  }

  // 3. For each new mint, count current holders via getTokenLargestAccounts
  //    (returns top 20 token accounts; counting non-zero ones is a holder proxy).
  //    For accuracy on > 20 holders, a real getProgramAccounts scan would be needed,
  //    but for stealth-eligibility we just need a baseline number to compare against.
  const sb = adminClient();
  const { data: existing } = await sb
    .from("app_state")
    .select("value")
    .eq("key", "holder_snapshots")
    .maybeSingle();
  const snapshots: Record<string, any> = (existing?.value as any) || {};

  const candidates = [...newMints.entries()].slice(0, 30); // cap to control runtime
  const added: Array<{ mint: string; holders: number; ageMin: number }> = [];
  const skipped: Array<{ mint: string; reason: string }> = [];

  for (let i = 0; i < candidates.length; i++) {
    const [mint, info] = candidates[i];
    if (i > 0) await sleep(200);

    // Skip if already in pool
    if (snapshots[mint]) {
      skipped.push({ mint: mint.slice(0, 12), reason: "already-in-pool" });
      continue;
    }

    try {
      const result = await rpc(heliusKey, "getTokenLargestAccounts", [mint, { commitment: "confirmed" }]);
      const accounts: any[] = result?.value || [];
      const nonZero = accounts.filter((a) => parseFloat(a.uiAmountString || "0") > 0);
      const holderProxy = nonZero.length;

      if (holderProxy < minHolders) {
        skipped.push({ mint: mint.slice(0, 12), reason: `holders=${holderProxy}<${minHolders}` });
        continue;
      }

      // Try to get the symbol via Helius getAsset (best effort)
      let symbol: string | undefined;
      try {
        const asset = await rpc(heliusKey, "getAsset", [mint]);
        symbol = asset?.content?.metadata?.symbol;
      } catch {}

      // Inject into snapshots with a timestamp slightly in the past so the
      // 5-min age gate opens immediately when the next sweep runs.
      // Use the actual mint creation time if available, else "now - 5 min".
      const createdAt = info.ts ? new Date(info.ts * 1000).toISOString() : new Date(Date.now() - 6 * 60 * 1000).toISOString();
      const ageMin = (Date.now() - new Date(createdAt).getTime()) / 60000;

      snapshots[mint] = {
        holders: holderProxy,
        ts: createdAt,
        symbol: symbol || mint.slice(0, 6) + "..."
      };
      added.push({ mint: mint.slice(0, 12), holders: holderProxy, ageMin: Math.round(ageMin) });
    } catch (e: any) {
      skipped.push({ mint: mint.slice(0, 12), reason: e.message?.slice(0, 60) || "rpc-error" });
    }
  }

  // 4. Persist
  await sb.from("app_state").upsert({ key: "holder_snapshots", value: snapshots });

  return NextResponse.json({
    ok: true,
    txs_scanned: txs.length,
    lookback_min: lookbackMin,
    mints_found: newMints.size,
    candidates_checked: candidates.length,
    added: added.length,
    skipped: skipped.length,
    pool_size_now: Object.keys(snapshots).length,
    sample_added: added.slice(0, 10),
    sample_skipped: skipped.slice(0, 5)
  });
}

export async function GET(req: NextRequest) {
  return POST(req);
}
