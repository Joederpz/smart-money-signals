/**
 * Creator checks: who launched a token, and how the bot has done on that
 * creator's tokens before.
 *
 * Meme coin creators often launch many tokens, and a creator whose last two
 * tokens rugged is likely to rug the next one. Holding several tokens from one
 * creator at once also means one dump can hit them all. This module finds a
 * token's creator for free (the wallet that paid for the mint's first
 * transaction, from two or more plain Solana RPC calls) and keeps a per-creator
 * tally built from the bot's own trades.jsonl, so it needs no new file.
 *
 * A creator found this way is a strong hint, not proof: a launchpad or a bot
 * can pay for the first transaction, so the same "creator" may stand for
 * many people.
 */
import { fetchWithTimeout } from "./http.js";

type RpcResult<T> = { ok: true; value: T } | { ok: false; error: string };

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<RpcResult<T>> {
  try {
    const r = await fetchWithTimeout(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    });
    if (!r.ok) return { ok: false, error: `RPC returned ${r.status}` };
    const j = (await r.json()) as { result?: T; error?: { message?: string } };
    if (j.error) return { ok: false, error: `RPC error: ${String(j.error.message ?? "unknown").slice(0, 80)}` };
    return { ok: true, value: j.result as T };
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 80) };
  }
}

/** The fee payer (first account key) of a getTransaction result, or null. */
export function feePayer(tx: any): string | null {
  const k = tx?.transaction?.message?.accountKeys?.[0];
  const key = typeof k === "string" ? k : k?.pubkey;
  return typeof key === "string" && key.length >= 32 ? key : null;
}

/**
 * Finds a token's creator: pages back through the mint's signatures (1000 a
 * page, at most maxPages) to its first transaction and returns that
 * transaction's fee payer. Null when the history is longer than maxPages (an
 * old token, not what the bot snipes) or the RPC fails. Cached per mint.
 */
export function createCreatorLookup(opts: { rpcUrl: string; maxPages?: number; failCacheMs?: number }) {
  const maxPages = opts.maxPages ?? 3;
  const failCacheMs = opts.failCacheMs ?? 10 * 60_000;
  const found = new Map<string, string>();
  const failed = new Map<string, number>();

  return async function lookup(mint: string): Promise<string | null> {
    const hit = found.get(mint);
    if (hit) return hit;
    const f = failed.get(mint);
    if (f && Date.now() - f < failCacheMs) return null;

    let before: string | undefined;
    let oldest: string | null = null;
    let complete = false;
    for (let page = 0; page < maxPages; page++) {
      const r = await rpc<Array<{ signature: string }>>(opts.rpcUrl, "getSignaturesForAddress", [
        mint,
        { limit: 1000, commitment: "confirmed", ...(before ? { before } : {}) }
      ]);
      if (!r.ok || !Array.isArray(r.value)) break;
      if (r.value.length) {
        oldest = r.value[r.value.length - 1].signature;
        before = oldest;
      }
      if (r.value.length < 1000) {
        complete = true;
        break;
      }
    }
    let creator: string | null = null;
    if (complete && oldest) {
      const t = await rpc<any>(opts.rpcUrl, "getTransaction", [
        oldest,
        { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }
      ]);
      if (t.ok) creator = feePayer(t.value);
    }
    if (creator) {
      found.set(mint, creator);
      if (found.size > 20_000) found.clear();
    } else {
      failed.set(mint, Date.now());
      if (failed.size > 20_000) failed.clear();
    }
    return creator;
  };
}

export type CreatorTally = { trades: number; wins: number; losses: number; realizedUsd: number };

/**
 * Per-strategy, per-creator results of closed trades. Rebuilt at start from
 * trades.jsonl ("open" events carry the creator, "close" events the result).
 */
export class CreatorBook {
  private byKey = new Map<string, CreatorTally>();
  private openCreator = new Map<string, string>(); // `${signal_id}:${strategy}` → creator

  private k(strategy: string, creator: string) {
    return `${strategy}:${creator}`;
  }

  get(strategy: string, creator: string): CreatorTally {
    return this.byKey.get(this.k(strategy, creator)) ?? { trades: 0, wins: 0, losses: 0, realizedUsd: 0 };
  }

  /** Count one closed trade. A trade that ends exactly flat counts as neither win nor loss. */
  add(strategy: string, creator: string, realizedUsd: number): void {
    const t = { ...this.get(strategy, creator) };
    t.trades++;
    if (realizedUsd > 0) t.wins++;
    else if (realizedUsd < 0) t.losses++;
    t.realizedUsd += realizedUsd;
    this.byKey.set(this.k(strategy, creator), t);
  }

  /**
   * Skip this creator's tokens? True once the bot has lost on at least
   * banAfterLosses of them and lost more often than it won. 0 turns it off.
   */
  banned(strategy: string, creator: string, banAfterLosses: number): boolean {
    if (!(banAfterLosses > 0)) return false;
    const t = this.get(strategy, creator);
    return t.losses >= banAfterLosses && t.losses > t.wins;
  }

  loadFromAudit(text: string): void {
    for (const line of text.split("\n")) {
      if (!line) continue;
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      const key = `${ev.signal_id}:${ev.strategy}`;
      if (ev.event === "open" && typeof ev.creator === "string") this.openCreator.set(key, ev.creator);
      else if (ev.event === "close" && typeof ev.realized_usd === "number") {
        const c = this.openCreator.get(key);
        if (c) {
          this.add(ev.strategy, c, ev.realized_usd);
          this.openCreator.delete(key);
        }
      }
    }
  }
}

/** Open positions per strategy from one creator. */
export function openFromCreator(positions: Array<{ strategy: string; creator?: string }>, strategy: string, creator: string): number {
  return positions.filter((p) => p.strategy === strategy && p.creator === creator).length;
}
