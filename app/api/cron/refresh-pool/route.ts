/**
 * Cron: keep the holder-snapshot pool fresh for stealth detection.
 *
 * Runs both:
 *  1. pump-scan (Helius) — discovers fresh pump.fun mints from last 60 min,
 *     adds those with 5+ holders to the pool. Free, no Birdeye CU.
 *  2. seed-holder-snapshots (Birdeye) — backstop with trending +
 *     new_listing tokens for ones pump.fun didn't catch.
 *
 * Recommended schedule: every 30-60 min via external watcher.
 *
 * Auth: Bearer CRON_SECRET or DEBUG_KEY.
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";
import { trendingTokens, newTokens, safeTokenOverview } from "@/lib/birdeye";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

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

  const sb = adminClient();
  const heliusKey = process.env.HELIUS_API_KEY;

  const { data: existing } = await sb
    .from("app_state")
    .select("value")
    .eq("key", "holder_snapshots")
    .maybeSingle();
  const snaps: Record<string, any> = (existing?.value as any) || {};
  const before = Object.keys(snaps).length;

  const log: any = { before, pump_scan: { added: 0, mints_found: 0 }, birdeye_seed: { added: 0 } };

  // ─── 1. pump-scan via Helius (free) ─────────────────────────────────────
  if (heliusKey) {
    try {
      const enhUrl = `https://api.helius.xyz/v0/addresses/${PUMP_FUN_PROGRAM}/transactions?api-key=${heliusKey}&limit=100`;
      const r = await fetch(enhUrl);
      if (r.ok) {
        const txs = await r.json();
        const cutoffSec = Math.floor((Date.now() - 60 * 60 * 1000) / 1000);
        const newMints = new Map<string, { ts: number }>();
        for (const tx of txs as any[]) {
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
        log.pump_scan.mints_found = newMints.size;

        let pumpAdded = 0;
        for (const [mint, info] of [...newMints.entries()].slice(0, 25)) {
          if (snaps[mint]) continue;
          await sleep(150);
          try {
            // DAS getTokenAccounts (up to 1000) — getTokenLargestAccounts
            // caps at 20 which breaks growth arithmetic on bigger tokens.
            const result = await rpc(heliusKey, "getTokenAccounts", { mint, limit: 1000, page: 1 });
            const items: any[] = result?.token_accounts || [];
            const holders = items.filter((a) => parseFloat(a.amount || "0") > 0).length;
            if (holders < 5) continue;

            let symbol: string | undefined;
            try {
              const asset = await rpc(heliusKey, "getAsset", [mint]);
              symbol = asset?.content?.metadata?.symbol;
            } catch {}

            const ts = info.ts ? new Date(info.ts * 1000).toISOString() : new Date(Date.now() - 6 * 60 * 1000).toISOString();
            snaps[mint] = { holders, ts, symbol: symbol || mint.slice(0, 6) };
            pumpAdded++;
          } catch {}
        }
        log.pump_scan.added = pumpAdded;
      } else {
        log.pump_scan.error = `helius enhanced ${r.status}`;
      }
    } catch (e: any) {
      log.pump_scan.error = e.message;
    }
  } else {
    log.pump_scan.error = "no HELIUS_API_KEY";
  }

  // ─── 2. Birdeye seed (trending + new_listing) for ones pump.fun missed ──
  try {
    const candidateAddrs = new Set<string>();
    const symMap: Record<string, string> = {};

    try {
      const { tokens } = await trendingTokens(15, 0);
      for (const t of tokens) if (t.address) { candidateAddrs.add(t.address); symMap[t.address] = t.symbol; }
    } catch {}
    try {
      const { items } = await newTokens(15, 1000);
      for (const t of items) if (t.address) {
        candidateAddrs.add(t.address);
        if (t.symbol) symMap[t.address] = t.symbol;
      }
    } catch {}

    let bdAdded = 0;
    const fresh = [...candidateAddrs].filter((a) => !snaps[a]).slice(0, 10);
    for (let i = 0; i < fresh.length; i++) {
      if (i > 0) await sleep(800);
      try {
        const meta = await safeTokenOverview(fresh[i]);
        if (meta && typeof meta.holder === "number" && meta.holder > 0) {
          snaps[fresh[i]] = {
            holders: meta.holder,
            ts: new Date().toISOString(),
            symbol: meta.symbol || symMap[fresh[i]]
          };
          bdAdded++;
        }
      } catch {}
    }
    log.birdeye_seed.added = bdAdded;
  } catch (e: any) {
    log.birdeye_seed.error = e.message;
  }

  // ─── 3. Holder history log: append-only per-token series for charts.
  //        For up to N existing pool tokens, refetch current Birdeye holder
  //        count and append to history array. Caps total array at 5000 to
  //        prevent unbounded growth (older entries trimmed FIFO).
  //        Set ?refreshHistory=0 to skip.
  const url = new URL(req.url);
  const doRefreshHistory = url.searchParams.get("refreshHistory") !== "0";
  // Default 60 — at 700ms sleep per call, 60 calls = ~42s which fits inside
  // Vercel's function timeout. Earlier 120 was timing out at ~84s. The pool
  // is 100-300 tokens; 60/run means each token gets refreshed every 1-2
  // cron runs which is acceptable. Override via ?historyN=N for more.
  const historyTokensPerRun = parseInt(url.searchParams.get("historyN") || "60");
  log.history_refresh = { appended: 0 };

  if (doRefreshHistory) {
    try {
      const { data: histData } = await sb
        .from("app_state")
        .select("value")
        .eq("key", "holder_history")
        .maybeSingle();
      const history: Array<{ a: string; h: number; t: string }> =
        (histData?.value as any) || [];

      // Pick 20 tokens whose latest history entry is oldest (or has none).
      const lastByAddr = new Map<string, number>();
      for (const e of history) {
        const ts = new Date(e.t).getTime();
        const cur = lastByAddr.get(e.a);
        if (!cur || ts > cur) lastByAddr.set(e.a, ts);
      }
      const poolAddrs = Object.keys(snaps);
      const sorted = poolAddrs.sort((a, b) => {
        const la = lastByAddr.get(a) ?? 0;
        const lb = lastByAddr.get(b) ?? 0;
        return la - lb; // oldest-history-first
      });
      const targets = sorted.slice(0, historyTokensPerRun);

      let appended = 0;
      const nowIso = new Date().toISOString();
      for (let i = 0; i < targets.length; i++) {
        if (i > 0) await sleep(700);
        try {
          const meta = await safeTokenOverview(targets[i]);
          if (meta && typeof meta.holder === "number" && meta.holder > 0) {
            history.push({ a: targets[i], h: meta.holder, t: nowIso });
            appended++;
          }
        } catch {}
      }

      // Trim FIFO to cap at 5000 entries
      const trimmed = history.length > 5000 ? history.slice(history.length - 5000) : history;
      await sb.from("app_state").upsert({ key: "holder_history", value: trimmed });
      log.history_refresh.appended = appended;
      log.history_refresh.total_entries = trimmed.length;
    } catch (e: any) {
      log.history_refresh.error = e.message;
    }
  }

  // ─── 4. Persist holder_snapshots — RACE FIX ──────────────────────────────
  // refresh-pool has the longest read-mutate-write window (~45s for the
  // history-refresh step). Without merge-before-write, pump-scan additions
  // during that window get overwritten. Re-read and merge so concurrent
  // writers' new entries survive.
  const { data: freshSnap } = await sb.from("app_state").select("value").eq("key", "holder_snapshots").maybeSingle();
  const liveSnaps: Record<string, any> = (freshSnap?.value as any) || {};
  const mergedSnaps = { ...liveSnaps, ...snaps };
  await sb.from("app_state").upsert({ key: "holder_snapshots", value: mergedSnaps });
  log.after = Object.keys(snaps).length;
  log.delta = log.after - before;

  return NextResponse.json({ ok: true, ...log });
}
