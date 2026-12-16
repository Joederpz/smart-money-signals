/**
 * Execution adapters: simulation + live (Jupiter aggregator).
 *
 * Sim is the default. Live mode is aggressively gated:
 *   - requires LIVE=true env
 *   - requires WALLET_SECRET_KEY env (valid base58 → 64-byte secret)
 *   - 3-second countdown at startup with abortable ctrl-C
 *   - refuses to start if @solana/web3.js isn't installed
 *
 * Failure-isolated: a single failed buy is logged and skipped; the bot keeps
 * running. Buys are never auto-retried (would burn fees on bad routes). Sells
 * are retried by the main loop on the next tick with wider slippage.
 *
 * Token amounts in live mode come from the wallet itself: the bot reads the
 * mint's real decimals and the wallet's token balance before and after each
 * swap, rather than trusting the quote or assuming 6 decimals.
 */
import { log } from "./log.js";
import { fetchWithTimeout } from "./http.js";

export type ExecResult =
  | {
      ok: true;
      txSig?: string;
      tokensReceived: number;
      pricePaid: number;
      /** Live only: exact raw token amount received on buy / sold on sell. */
      atomicAmount?: string;
      /** Live only: the mint's decimals. */
      decimals?: number;
      /** Anything unusual worth recording in the audit log. */
      note?: string;
    }
  | { ok: false; error: string };

export type SellOptions = {
  /** Exact raw token amount from the buy. Preferred over tokensToSell in live mode. */
  atomicAmount?: string;
  /** Slippage for this sell attempt, in basis points. */
  slippageBps?: number;
};

export interface Exec {
  buy(tokenAddress: string, usdNotional: number, symbol: string): Promise<ExecResult>;
  sell(tokenAddress: string, tokensToSell: number, symbol: string, opts?: SellOptions): Promise<ExecResult>;
  mode: "sim" | "live";
}

// ─────────────────────────────────────────────────────────────────────────────
// SIM ADAPTER — used by default. No wallet, no RPC, no real money.
// ─────────────────────────────────────────────────────────────────────────────

export function createSimExec(getPrice: (addr: string) => Promise<number | null>): Exec {
  return {
    mode: "sim",
    async buy(tokenAddress, usdNotional, symbol) {
      const price = await getPrice(tokenAddress);
      if (!price || price <= 0) {
        return { ok: false, error: "no price available" };
      }
      const tokensReceived = usdNotional / price;
      log.info(
        `📝 SIM BUY  $${symbol.padEnd(8)} ${fmtTokens(tokensReceived)} tokens  entry $${price.toPrecision(4)}`
      );
      return { ok: true, tokensReceived, pricePaid: price };
    },
    async sell(tokenAddress, tokensToSell, symbol) {
      const price = await getPrice(tokenAddress);
      if (!price || price <= 0) {
        return { ok: false, error: "no exit price available" };
      }
      const usdReceived = tokensToSell * price;
      log.info(
        `📝 SIM SELL $${symbol.padEnd(8)} ${fmtTokens(tokensToSell)} tokens  exit  $${price.toPrecision(4)}  (~$${usdReceived.toFixed(2)})`
      );
      return { ok: true, tokensReceived: usdReceived, pricePaid: price };
    }
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// LIVE ADAPTER — Jupiter aggregator. Only loaded if user explicitly opts in.
// ─────────────────────────────────────────────────────────────────────────────

const SOL_MINT = "So11111111111111111111111111111111111111112";

export type PriorityLevel = "medium" | "high" | "veryHigh";

export type LiveExecOptions = {
  /** Slippage for buys, in basis points (100 = 1%). */
  buySlippageBps: number;
  /** Default slippage for sells when the caller doesn't pass one. */
  sellSlippageBps: number;
  /** Jupiter priority-fee level. */
  priorityLevel: PriorityLevel;
  /** Cap on the priority fee per swap, in lamports. */
  priorityMaxLamports: number;
  /**
   * Jupiter API key (from portal.jup.ag). With a key the bot uses api.jup.ag;
   * without one it falls back to lite-api.jup.ag, which Jupiter has deprecated.
   */
  jupiterApiKey: string;
};

export async function createLiveExec(
  walletSecretKey: string,
  rpcUrl: string,
  opts: LiveExecOptions
): Promise<Exec> {
  // Lazy import so users running sim mode don't even need @solana/web3.js
  let web3: typeof import("@solana/web3.js");
  try {
    web3 = await import("@solana/web3.js");
  } catch {
    throw new Error(
      "LIVE=true requires @solana/web3.js. Install with: npm install @solana/web3.js"
    );
  }

  // Parse wallet — accepts base58 string OR JSON array of bytes
  let secretBytes: Uint8Array;
  try {
    if (walletSecretKey.startsWith("[")) {
      secretBytes = new Uint8Array(JSON.parse(walletSecretKey));
    } else {
      const bs58 = await import("bs58").catch(() => null);
      if (!bs58) {
        throw new Error("bs58 required for base58 secret keys. Install with: npm install bs58");
      }
      secretBytes = bs58.default.decode(walletSecretKey);
    }
    if (secretBytes.length !== 64) {
      throw new Error(`expected 64-byte secret, got ${secretBytes.length}`);
    }
  } catch (e: any) {
    // Never echo the key itself — only the reason it failed to parse.
    throw new Error(`WALLET_SECRET_KEY parse failed: ${e?.message}`);
  }

  const keypair = web3.Keypair.fromSecretKey(secretBytes);
  const connection = new web3.Connection(rpcUrl, "confirmed");
  const pubkey = keypair.publicKey.toBase58();

  // Validate wallet has *some* SOL to pay fees + swap
  const balanceLamports = await connection.getBalance(keypair.publicKey);
  const balanceSol = balanceLamports / 1e9;
  log.info(`💼 LIVE wallet ${pubkey.slice(0, 8)}…${pubkey.slice(-6)} · ${balanceSol.toFixed(4)} SOL`);
  if (balanceSol < 0.05) {
    throw new Error(`Wallet balance too low (${balanceSol} SOL). Need at least 0.05 SOL for fees + first swap.`);
  }

  const jupBase = opts.jupiterApiKey ? "https://api.jup.ag/swap/v1" : "https://lite-api.jup.ag/swap/v1";
  const jupHeaders: Record<string, string> = opts.jupiterApiKey ? { "x-api-key": opts.jupiterApiKey } : {};
  log.info(
    `🪐 Jupiter: ${opts.jupiterApiKey ? "api.jup.ag (keyed)" : "lite-api.jup.ag (deprecated — set JUPITER_API_KEY)"}  ·  buy slippage ${opts.buySlippageBps} bps  ·  priority ${opts.priorityLevel} (max ${opts.priorityMaxLamports} lamports)`
  );

  // ── on-chain reads ──────────────────────────────────────────────────────────

  const decimalsCache = new Map<string, number>();

  /** The mint's real decimals, or null if they can't be read. Never guesses. */
  async function mintDecimals(mint: string): Promise<number | null> {
    const cached = decimalsCache.get(mint);
    if (cached != null) return cached;
    try {
      const info = await connection.getParsedAccountInfo(new web3.PublicKey(mint));
      const data = info?.value?.data;
      const d = data && typeof data === "object" && "parsed" in data ? (data as any).parsed?.info?.decimals : undefined;
      if (typeof d !== "number") return null;
      decimalsCache.set(mint, d);
      return d;
    } catch {
      return null;
    }
  }

  /** Raw token balance this wallet holds for a mint (summed over its token accounts). */
  async function tokenBalance(mint: string): Promise<bigint | null> {
    try {
      const res = await connection.getParsedTokenAccountsByOwner(keypair.publicKey, {
        mint: new web3.PublicKey(mint)
      });
      let total = 0n;
      for (const acc of res.value ?? []) {
        const amt = acc?.account?.data?.parsed?.info?.tokenAmount?.amount;
        if (typeof amt === "string") total += BigInt(amt);
      }
      return total;
    } catch {
      return null;
    }
  }

  /**
   * Read the balance after a swap. RPC nodes can lag a moment behind the
   * confirmation, so poll briefly until it moves in the expected direction.
   */
  async function balanceAfter(mint: string, before: bigint | null, direction: "up" | "down"): Promise<bigint | null> {
    let last: bigint | null = null;
    for (let i = 0; i < 4; i++) {
      last = await tokenBalance(mint);
      if (last != null && before != null) {
        if (direction === "up" ? last > before : last < before) return last;
      }
      await sleep(1500);
    }
    return last;
  }

  // ── Jupiter ─────────────────────────────────────────────────────────────────

  async function jupiterQuote(inputMint: string, outputMint: string, amountAtomic: bigint, slippageBps: number) {
    const url = `${jupBase}/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountAtomic.toString()}&slippageBps=${slippageBps}&restrictIntermediateTokens=true`;
    const r = await fetchWithTimeout(url, { headers: jupHeaders });
    if (!r.ok) throw new Error(`jupiter quote ${r.status}: ${(await r.text()).slice(0, 120)}`);
    return r.json() as Promise<any>;
  }

  async function jupiterSwap(quote: any): Promise<string> {
    const swapResp = await fetchWithTimeout(`${jupBase}/swap`, {
      method: "POST",
      headers: { "content-type": "application/json", ...jupHeaders },
      body: JSON.stringify({
        quoteResponse: quote,
        userPublicKey: pubkey,
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: {
          priorityLevelWithMaxLamports: { maxLamports: opts.priorityMaxLamports, priorityLevel: opts.priorityLevel }
        }
      })
    });
    if (!swapResp.ok) {
      throw new Error(`jupiter swap ${swapResp.status}: ${(await swapResp.text()).slice(0, 120)}`);
    }
    const { swapTransaction, lastValidBlockHeight } = (await swapResp.json()) as {
      swapTransaction: string;
      lastValidBlockHeight?: number;
    };
    const tx = web3.VersionedTransaction.deserialize(Buffer.from(swapTransaction, "base64"));
    tx.sign([keypair]);
    const sig = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 2 });
    // Confirm against the transaction's own blockhash window, so an expired
    // transaction is reported as failed instead of hanging or guessing.
    const blockhash = tx.message.recentBlockhash;
    const validUntil = lastValidBlockHeight ?? (await connection.getLatestBlockhash("confirmed")).lastValidBlockHeight;
    const confirmation = await connection.confirmTransaction(
      { signature: sig, blockhash, lastValidBlockHeight: validUntil },
      "confirmed"
    );
    if (confirmation.value.err) {
      throw new Error(`tx error: ${JSON.stringify(confirmation.value.err)}`);
    }
    return sig;
  }

  return {
    mode: "live",

    async buy(tokenAddress, usdNotional, symbol) {
      try {
        const decimals = await mintDecimals(tokenAddress);
        if (decimals == null) return { ok: false, error: "couldn't read token decimals — skipping rather than guessing" };

        // Convert USD → SOL → lamports using current SOL price (rough but fine for sizing)
        const solPrice = await fetchSolPrice();
        if (!solPrice) return { ok: false, error: "no SOL price" };
        const lamportsIn = BigInt(Math.floor((usdNotional / solPrice) * 1e9));

        const before = await tokenBalance(tokenAddress);
        const quote = await jupiterQuote(SOL_MINT, tokenAddress, lamportsIn, opts.buySlippageBps);
        const quotedOut = BigInt(quote?.outAmount ?? "0");
        if (quotedOut <= 0n) return { ok: false, error: "quote returned 0 tokens" };

        let txSig: string | undefined;
        let swapError: string | undefined;
        try {
          txSig = await jupiterSwap(quote);
        } catch (e: any) {
          swapError = e?.message || "unknown";
        }

        // What actually landed in the wallet decides the position size.
        const after = await balanceAfter(tokenAddress, before, "up");
        const delta = before != null && after != null && after > before ? after - before : null;

        let received: bigint;
        let note: string | undefined;
        if (delta != null) {
          received = delta;
          if (swapError) note = `swap reported an error (${swapError.slice(0, 80)}) but tokens arrived — position recorded`;
        } else if (!swapError) {
          // Swap confirmed but the balance read failed: fall back to the quote, with the real decimals.
          received = quotedOut;
          note = "balance read failed after buy — size taken from Jupiter quote";
        } else {
          log.warn(`❌ LIVE BUY FAILED $${symbol}: ${swapError.slice(0, 200)}`);
          return { ok: false, error: swapError };
        }
        if (note) log.warn(`  ⚠️  ${note}`);

        const tokensReceived = Number(received) / 10 ** decimals;
        const pricePaid = usdNotional / tokensReceived;
        log.info(
          `✅ LIVE BUY  $${symbol.padEnd(8)} ${fmtTokens(tokensReceived)} tokens  (${decimals} decimals)  tx ${txSig ? txSig.slice(0, 12) + "…" : "unknown"}`
        );
        return { ok: true, txSig, tokensReceived, pricePaid, atomicAmount: received.toString(), decimals, note };
      } catch (e: any) {
        log.warn(`❌ LIVE BUY FAILED $${symbol}: ${e?.message?.slice(0, 200)}`);
        return { ok: false, error: e?.message || "unknown" };
      }
    },

    async sell(tokenAddress, tokensToSell, symbol, sellOpts = {}) {
      try {
        const slippageBps = sellOpts.slippageBps ?? opts.sellSlippageBps;
        const decimals = await mintDecimals(tokenAddress);
        if (decimals == null) return { ok: false, error: "couldn't read token decimals" };

        // Prefer the exact amount recorded at buy time; positions saved by older
        // versions only have the UI amount, so convert that with the real decimals.
        const wanted = sellOpts.atomicAmount
          ? BigInt(sellOpts.atomicAmount)
          : BigInt(Math.floor(tokensToSell * 10 ** decimals));

        const before = await tokenBalance(tokenAddress);
        if (before == null) return { ok: false, error: "couldn't read wallet token balance" };
        if (before === 0n) {
          // Nothing left to sell: an earlier sell most likely landed even though
          // its confirmation failed. Close the position instead of retrying forever.
          const note = "wallet holds none of this token — an earlier sell probably landed; closing position";
          log.warn(`  ⚠️  ${note}`);
          return { ok: true, tokensReceived: 0, pricePaid: 0, atomicAmount: "0", decimals, note };
        }
        const amount = wanted > before ? before : wanted;
        if (amount <= 0n) return { ok: false, error: "zero atomic amount" };

        const quote = await jupiterQuote(tokenAddress, SOL_MINT, amount, slippageBps);
        const solOut = Number(quote?.outAmount ?? 0) / 1e9;
        const solPrice = await fetchSolPrice();
        const usdReceived = solPrice ? solOut * solPrice : 0;

        let txSig: string | undefined;
        let swapError: string | undefined;
        try {
          txSig = await jupiterSwap(quote);
        } catch (e: any) {
          swapError = e?.message || "unknown";
        }

        let note: string | undefined;
        if (swapError) {
          // The transaction may have landed even though confirmation failed.
          const after = await balanceAfter(tokenAddress, before, "down");
          if (after != null && after <= before - amount) {
            note = `swap reported an error (${swapError.slice(0, 80)}) but the tokens left the wallet — treating as sold`;
            log.warn(`  ⚠️  ${note}`);
          } else {
            log.warn(`❌ LIVE SELL FAILED $${symbol} (slippage ${slippageBps} bps): ${swapError.slice(0, 200)}`);
            return { ok: false, error: swapError };
          }
        }

        log.info(
          `✅ LIVE SELL $${symbol.padEnd(8)} → ${solOut.toFixed(4)} SOL (~$${usdReceived.toFixed(2)})  slippage ${slippageBps} bps  tx ${txSig ? txSig.slice(0, 12) + "…" : "unknown"}`
        );
        return { ok: true, txSig, tokensReceived: usdReceived, pricePaid: 0, atomicAmount: amount.toString(), decimals, note };
      } catch (e: any) {
        log.warn(`❌ LIVE SELL FAILED $${symbol}: ${e?.message?.slice(0, 200)}`);
        return { ok: false, error: e?.message || "unknown" };
      }
    }
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// helpers
// ─────────────────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function fmtTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
  return n.toFixed(2);
}

/**
 * SOL/USD from DexScreener. Uses the deepest SOL pair quoted in USDC or USDT,
 * rather than whichever pair happens to come first in the response.
 */
export async function fetchSolPrice(): Promise<number | null> {
  try {
    const r = await fetchWithTimeout(`https://api.dexscreener.com/latest/dex/tokens/${SOL_MINT}`);
    if (!r.ok) return null;
    const j = (await r.json()) as {
      pairs?: Array<{
        priceUsd?: string;
        baseToken?: { address?: string };
        quoteToken?: { symbol?: string };
        liquidity?: { usd?: number };
      }>;
    };
    const usdPairs = (j.pairs || []).filter(
      (p) => p.baseToken?.address === SOL_MINT && ["USDC", "USDT"].includes(p.quoteToken?.symbol ?? "")
    );
    usdPairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
    const p = parseFloat(usdPairs[0]?.priceUsd || "");
    return isNaN(p) || p <= 0 ? null : p;
  } catch {
    return null;
  }
}

/**
 * 3-second abortable countdown before live mode starts taking real actions.
 * Returns true if user didn't abort. The bot calls this once at startup.
 */
export async function liveCountdown(): Promise<boolean> {
  log.warn("⚠️  LIVE MODE — real swaps will execute. Ctrl-C in the next 3 seconds to abort.");
  for (let i = 3; i > 0; i--) {
    log.warn(`   starting in ${i}...`);
    await sleep(1000);
  }
  log.info("✅ Live mode armed. Polling for signals...");
  return true;
}
