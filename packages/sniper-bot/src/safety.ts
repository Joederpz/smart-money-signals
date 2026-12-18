/**
 * Free rug checks, run on a token before the bot buys it (every mode).
 *
 * Uses only free sources: one Solana RPC call (getAccountInfo on the token's
 * mint) and one DexScreener call. It rejects a token when:
 *
 *   - freeze authority is set     — the creator can freeze your tokens so you can't sell
 *   - mint authority is set       — the creator can print more and dump on you
 *   - Token-2022 tricks are on    — a permanent delegate (can take your tokens),
 *                                   a transfer hook (can block or tax sells),
 *                                   a transfer fee or an authority that can add one,
 *                                   non-transferable tokens, accounts frozen by default,
 *                                   or a pause switch
 *   - the biggest pool has less than MIN_LIQUIDITY_USD, or DexScreener has no
 *     pool at all (the bot then couldn't price the token to manage its exits)
 *
 * If the RPC can't be reached the token is rejected too: "couldn't check" is
 * not the same as "safe". These checks catch the common rug setups. They don't
 * check who holds the supply, whether the pool's liquidity is locked, or
 * anything about the team, so a token that passes can still go to zero.
 */
import { fetchWithTimeout } from "./http.js";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export type SafetyOptions = {
  rpcUrl: string;
  minLiquidityUsd: number; // 0 turns the liquidity check off
  allowMintAuthority: boolean;
  allowFreezeAuthority: boolean;
  cacheMs?: number;
};

export type SafetyResult = {
  ok: boolean;
  reasons: string[]; // why it was rejected (empty when ok)
  liquidityUsd: number | null;
};

type Ext = { extension?: string; state?: any };

/** Pure check of a jsonParsed mint account. Exported for tests. */
export function mintProblems(
  value: { owner?: string; data?: any } | null | undefined,
  opts: Pick<SafetyOptions, "allowMintAuthority" | "allowFreezeAuthority">
): string[] {
  if (!value) return ["mint account not found"];
  if (value.owner !== TOKEN_PROGRAM && value.owner !== TOKEN_2022_PROGRAM) return ["not an SPL token mint"];
  const parsed = value.data?.parsed;
  if (!parsed || parsed.type !== "mint" || !parsed.info) return ["couldn't read the mint account"];
  const info = parsed.info;
  const out: string[] = [];
  if (info.freezeAuthority && !opts.allowFreezeAuthority) out.push("freeze authority is set (creator can freeze holders)");
  if (info.mintAuthority && !opts.allowMintAuthority) out.push("mint authority is set (creator can print more)");

  const exts: Ext[] = Array.isArray(info.extensions) ? info.extensions : [];
  for (const e of exts) {
    const s = e.state ?? {};
    switch (e.extension) {
      case "permanentDelegate":
        if (s.delegate) out.push("permanent delegate (someone can move anyone's tokens)");
        break;
      case "transferHook":
        if (s.programId) out.push("transfer hook (a program runs on every transfer and can block sells)");
        else if (s.authority) out.push("transfer hook can be switched on later");
        break;
      case "transferFeeConfig": {
        const fees = [s.olderTransferFee?.transferFeeBasisPoints, s.newerTransferFee?.transferFeeBasisPoints].map(Number);
        if (fees.some((f) => f > 0)) out.push(`transfer fee of up to ${Math.max(...fees) / 100}%`);
        else if (s.transferFeeConfigAuthority) out.push("transfer fee can be added later");
        break;
      }
      case "nonTransferable":
        out.push("tokens can't be transferred");
        break;
      case "defaultAccountState":
        if (s.accountState === "frozen") out.push("new holders start frozen");
        break;
      case "pausableConfig":
        if (s.paused) out.push("transfers are paused");
        else if (s.authority && !opts.allowFreezeAuthority) out.push("creator can pause all transfers");
        break;
    }
  }
  return out;
}

/** Biggest Solana pool's USD liquidity on DexScreener, or null if it lists none. */
export function bestLiquidityUsd(dexScreenerBody: any): number | null {
  const pairs: any[] = Array.isArray(dexScreenerBody?.pairs) ? dexScreenerBody.pairs : [];
  let best: number | null = null;
  for (const p of pairs) {
    if (p?.chainId && p.chainId !== "solana") continue;
    const usd = Number(p?.liquidity?.usd);
    if (Number.isFinite(usd) && (best == null || usd > best)) best = usd;
  }
  return best;
}

export type SafetyChecker = { check(mint: string): Promise<SafetyResult> };

export function createSafetyChecker(opts: SafetyOptions): SafetyChecker {
  const cacheMs = opts.cacheMs ?? 60_000;
  const cache = new Map<string, { at: number; result: SafetyResult }>();

  async function getMint(mint: string): Promise<{ value: any } | { error: string }> {
    try {
      const r = await fetchWithTimeout(opts.rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getAccountInfo",
          params: [mint, { encoding: "jsonParsed", commitment: "confirmed" }]
        })
      });
      if (!r.ok) return { error: `RPC returned ${r.status}` };
      const j = (await r.json()) as { result?: { value: any }; error?: { message?: string } };
      if (j.error) return { error: `RPC error: ${String(j.error.message ?? "unknown").slice(0, 80)}` };
      if (!j.result) return { error: "RPC gave no result" };
      return { value: j.result.value };
    } catch (e: any) {
      return { error: String(e?.message ?? e).slice(0, 80) };
    }
  }

  async function getLiquidity(mint: string): Promise<number | null | "error"> {
    try {
      const r = await fetchWithTimeout(`https://api.dexscreener.com/latest/dex/tokens/${mint}`);
      if (!r.ok) return "error";
      return bestLiquidityUsd(await r.json());
    } catch {
      return "error";
    }
  }

  async function check(mint: string): Promise<SafetyResult> {
    const hit = cache.get(mint);
    if (hit && Date.now() - hit.at < cacheMs) return hit.result;

    const [m, liq] = await Promise.all([
      getMint(mint),
      opts.minLiquidityUsd > 0 ? getLiquidity(mint) : Promise.resolve(null)
    ]);
    const reasons: string[] = [];
    if ("error" in m) reasons.push(`couldn't check the mint (${m.error})`);
    else reasons.push(...mintProblems(m.value, opts));

    let liquidityUsd: number | null = null;
    if (opts.minLiquidityUsd > 0) {
      if (liq === "error") reasons.push("couldn't check liquidity on DexScreener");
      else if (liq == null) reasons.push("no pool on DexScreener (couldn't price it to manage exits)");
      else {
        liquidityUsd = liq;
        if (liq < opts.minLiquidityUsd) reasons.push(`liquidity $${Math.round(liq)} is under $${opts.minLiquidityUsd}`);
      }
    }

    const result: SafetyResult = { ok: reasons.length === 0, reasons, liquidityUsd };
    // Don't remember a failed lookup: the next signal should try again
    if (!reasons.some((r) => r.startsWith("couldn't"))) cache.set(mint, { at: Date.now(), result });
    if (cache.size > 2000) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return result;
  }

  return { check };
}
