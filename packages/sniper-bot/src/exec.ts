/**
 * Execution adapters: simulation + live (Jupiter aggregator).
 *
 * Sim is the default. Live mode is aggressively gated:
 *   - requires LIVE=true env
 *   - requires WALLET_SECRET_KEY env (valid base58 → 64-byte secret)
 *   - 3-second countdown at startup with abortable ctrl-C
 *   - refuses to start if @solana/web3.js isn't installed
 *
 * Failure-isolated: a single failed swap is logged and skipped; the bot keeps
 * running. Never auto-retries (would burn fees on bad routes).
 */
import { log } from "./log.js";

export type ExecResult =
  | { ok: true; txSig?: string; tokensReceived: number; pricePaid: number }
  | { ok: false; error: string };

export interface Exec {
  buy(tokenAddress: string, usdNotional: number, symbol: string): Promise<ExecResult>;
  sell(tokenAddress: string, tokensToSell: number, symbol: string): Promise<ExecResult>;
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

export async function createLiveExec(
  walletSecretKey: string,
  rpcUrl: string,
  slippageBps = 100 // 1% default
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

  async function jupiterQuote(inputMint: string, outputMint: string, amountAtomic: number) {
    const url = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountAtomic}&slippageBps=${slippageBps}&restrictIntermediateTokens=true`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`jupiter quote ${r.status}: ${(await r.text()).slice(0, 120)}`);
    return r.json() as Promise<any>;
  }

  async function jupiterSwap(quote: any) {
    const swapResp = await fetch("https://lite-api.jup.ag/swap/v1/swap", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        quoteResponse: quote,
        userPublicKey: pubkey,
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 1_000_000, priorityLevel: "medium" } }
      })
    });
    if (!swapResp.ok) {
      throw new Error(`jupiter swap ${swapResp.status}: ${(await swapResp.text()).slice(0, 120)}`);
    }
    const { swapTransaction } = (await swapResp.json()) as { swapTransaction: string };
    const tx = web3.VersionedTransaction.deserialize(Buffer.from(swapTransaction, "base64"));
    tx.sign([keypair]);
    const sig = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 2 });
    const confirmation = await connection.confirmTransaction(sig, "confirmed");
    if (confirmation.value.err) {
      throw new Error(`tx error: ${JSON.stringify(confirmation.value.err)}`);
    }
    return sig;
  }

  return {
    mode: "live",
    async buy(tokenAddress, usdNotional, symbol) {
      try {
        // Convert USD → SOL → lamports using current SOL price (rough but fine for sizing)
        const solPrice = await fetchSolPrice();
        if (!solPrice) return { ok: false, error: "no SOL price" };
        const solIn = usdNotional / solPrice;
        const lamportsIn = Math.floor(solIn * 1e9);

        const quote = await jupiterQuote(SOL_MINT, tokenAddress, lamportsIn);
        const expectedTokens = Number(quote.outAmount);
        if (!expectedTokens || expectedTokens <= 0) return { ok: false, error: "quote returned 0 tokens" };

        const txSig = await jupiterSwap(quote);
        const decimals = guessDecimals(tokenAddress, quote);
        const tokensReceived = expectedTokens / 10 ** decimals;
        const pricePaid = usdNotional / tokensReceived;
        log.info(
          `✅ LIVE BUY  $${symbol.padEnd(8)} ${fmtTokens(tokensReceived)} tokens  tx ${txSig.slice(0, 12)}…`
        );
        return { ok: true, txSig, tokensReceived, pricePaid };
      } catch (e: any) {
        log.warn(`❌ LIVE BUY FAILED $${symbol}: ${e?.message?.slice(0, 200)}`);
        return { ok: false, error: e?.message || "unknown" };
      }
    },
    async sell(tokenAddress, tokensToSell, symbol) {
      try {
        const decimals = await fetchDecimals(connection, web3, tokenAddress);
        const atomicAmount = Math.floor(tokensToSell * 10 ** decimals);
        if (atomicAmount <= 0) return { ok: false, error: "zero atomic amount" };

        const quote = await jupiterQuote(tokenAddress, SOL_MINT, atomicAmount);
        const solOut = Number(quote.outAmount) / 1e9;
        const solPrice = await fetchSolPrice();
        const usdReceived = solPrice ? solOut * solPrice : 0;

        const txSig = await jupiterSwap(quote);
        log.info(
          `✅ LIVE SELL $${symbol.padEnd(8)} → ${solOut.toFixed(4)} SOL (~$${usdReceived.toFixed(2)})  tx ${txSig.slice(0, 12)}…`
        );
        return { ok: true, txSig, tokensReceived: usdReceived, pricePaid: 0 };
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

function fmtTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
  return n.toFixed(2);
}

async function fetchSolPrice(): Promise<number | null> {
  try {
    const r = await fetch("https://api.dexscreener.com/latest/dex/tokens/So11111111111111111111111111111111111111112");
    const j = (await r.json()) as { pairs?: Array<{ priceUsd?: string }> };
    const p = parseFloat(j.pairs?.[0]?.priceUsd || "");
    return isNaN(p) ? null : p;
  } catch {
    return null;
  }
}

function guessDecimals(_tokenAddress: string, quote: any): number {
  // Jupiter quote responses sometimes include outputDecimals
  return Number(quote?.outputDecimals ?? 6);
}

async function fetchDecimals(connection: any, web3: any, mint: string): Promise<number> {
  try {
    const mintInfo = await connection.getParsedAccountInfo(new web3.PublicKey(mint));
    const data = mintInfo?.value?.data;
    if (data && typeof data === "object" && "parsed" in data) {
      const parsed = (data as any).parsed;
      return Number(parsed?.info?.decimals ?? 6);
    }
  } catch {}
  return 6;
}

/**
 * 3-second abortable countdown before live mode starts taking real actions.
 * Returns true if user didn't abort. The bot calls this once at startup.
 */
export async function liveCountdown(): Promise<boolean> {
  log.warn("⚠️  LIVE MODE — real swaps will execute. Ctrl-C in the next 3 seconds to abort.");
  for (let i = 3; i > 0; i--) {
    log.warn(`   starting in ${i}...`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  log.info("✅ Live mode armed. Polling for signals...");
  return true;
}
