/**
 * Yellowstone gRPC wallet stream.
 *
 * Standalone mode used to poll Birdeye's trader endpoint for a batch of wallets
 * every tick: with 100 wallets and a batch of 10 per 20s tick, a buy could sit
 * unseen for over three minutes, and every poll cost Birdeye compute units.
 *
 * This module instead opens one Yellowstone (Geyser) gRPC subscription for
 * every transaction that touches a tracked wallet, works out from the balance
 * changes whether the wallet bought or sold a token, and pushes the trade into
 * the same buffer the poller fills. detect.ts doesn't know or care where the
 * trades came from.
 *
 * The client (@triton-one/yellowstone-grpc) is an optional dependency and is
 * only imported when GRPC_ENDPOINT is set.
 */
import { log } from "./log.js";
import { buffer, type Trade } from "./poll.js";
import type { Wallet } from "./wallets.js";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
const USD_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB" // USDT
]);

// ─── the slice of a Yellowstone update this module reads ─────────────────────
// Kept structural (not imported from the client) so the parser can be tested
// without the native client installed.

export type TokenBalanceLike = {
  accountIndex: number;
  mint: string;
  owner: string;
  uiTokenAmount?: { amount: string; decimals: number } | undefined;
};

export type TxUpdateLike = {
  transaction?: {
    signature: Uint8Array;
    isVote?: boolean;
    transaction?: { message?: { accountKeys: Uint8Array[] } | undefined } | undefined;
    meta?:
      | {
          err?: unknown;
          fee: string;
          preBalances: string[];
          postBalances: string[];
          preTokenBalances: TokenBalanceLike[];
          postTokenBalances: TokenBalanceLike[];
          loadedWritableAddresses?: Uint8Array[];
          loadedReadonlyAddresses?: Uint8Array[];
        }
      | undefined;
  };
  slot: string;
};

// ─── base58 (no bs58 dependency) ─────────────────────────────────────────────

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i]!;
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j]! << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "1".repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]!];
  return out;
}

// ─── parser ──────────────────────────────────────────────────────────────────

/** One transaction in the shape the parser needs, whichever feed it came from. */
export type NormalizedTx = {
  signature: string;
  failed: boolean;
  /** Static keys, then loaded writable, then loaded readonly (the order balances use). */
  accountKeys: string[];
  fee: string | number;
  preBalances: Array<string | number>;
  postBalances: Array<string | number>;
  preTokenBalances: TokenBalanceLike[];
  postTokenBalances: TokenBalanceLike[];
};

/** Yellowstone update → NormalizedTx (null if it carries no transaction). */
export function fromGrpc(update: TxUpdateLike): NormalizedTx | null {
  const info = update.transaction;
  const meta = info?.meta;
  const message = info?.transaction?.message;
  if (!info || !meta || !message) return null;
  return {
    signature: base58(info.signature),
    failed: !!meta.err,
    accountKeys: [
      ...message.accountKeys,
      ...(meta.loadedWritableAddresses ?? []),
      ...(meta.loadedReadonlyAddresses ?? [])
    ].map(base58),
    fee: meta.fee,
    preBalances: meta.preBalances,
    postBalances: meta.postBalances,
    preTokenBalances: meta.preTokenBalances,
    postTokenBalances: meta.postTokenBalances
  };
}

export type ParseResult =
  | { kind: "trade"; trade: Trade }
  | { kind: "skip"; reason: "failed" | "no_wallet" | "no_swap" | "multi_token" | "direction" | "no_sol_price" | "dust" };

/** gRPC entry point, kept for callers and tests. */
export function parseTransaction(
  update: TxUpdateLike,
  tracked: Map<string, Wallet>,
  solPriceUsd: number | null,
  receivedAtMs: number = Date.now(),
  minUsd = 1
): ParseResult[] {
  const tx = fromGrpc(update);
  if (!tx) return [{ kind: "skip", reason: "no_swap" }];
  return parseNormalized(tx, tracked, solPriceUsd, receivedAtMs, minUsd);
}

/**
 * Turn one transaction into at most one Trade per tracked wallet it touches.
 *
 * A trade is: exactly one non-quote token balance changed for the wallet, and
 * its quote balance (SOL, wSOL, USDC, USDT) moved the other way. Anything else
 * (plain transfers, airdrops, LP adds, multi-hop dust) is skipped.
 *
 * Native SOL includes the network fee when the wallet paid it, so the fee is
 * added back. Rent for a new token account and priority tips still count
 * toward the quote side, which slightly overstates a first buy's size.
 */
export function parseNormalized(
  tx: NormalizedTx,
  tracked: Map<string, Wallet>,
  solPriceUsd: number | null,
  receivedAtMs: number = Date.now(),
  minUsd = 1
): ParseResult[] {
  if (tx.failed) return [{ kind: "skip", reason: "failed" }];
  const keys = tx.accountKeys;

  const walletsInTx = [...new Set(keys)].filter((k) => tracked.has(k));
  // Token balance owners can include a tracked wallet whose own address isn't in the keys.
  for (const tb of [...tx.preTokenBalances, ...tx.postTokenBalances]) {
    if (tracked.has(tb.owner) && !walletsInTx.includes(tb.owner)) walletsInTx.push(tb.owner);
  }
  if (!walletsInTx.length) return [{ kind: "skip", reason: "no_wallet" }];

  const results: ParseResult[] = [];

  for (const wallet of walletsInTx) {
    // Per-mint token change for accounts this wallet owns, in atomic units.
    const deltas = new Map<string, { atomic: bigint; decimals: number }>();
    const add = (tb: TokenBalanceLike, sign: 1n | -1n) => {
      if (tb.owner !== wallet || !tb.uiTokenAmount) return;
      const cur = deltas.get(tb.mint) ?? { atomic: 0n, decimals: tb.uiTokenAmount.decimals };
      cur.atomic += sign * BigInt(tb.uiTokenAmount.amount);
      deltas.set(tb.mint, cur);
    };
    for (const tb of tx.preTokenBalances) add(tb, -1n);
    for (const tb of tx.postTokenBalances) add(tb, 1n);

    // Native SOL change, fee added back for the fee payer (index 0).
    let lamports = 0n;
    const idx = keys.indexOf(wallet);
    if (idx >= 0 && tx.preBalances[idx] !== undefined && tx.postBalances[idx] !== undefined) {
      lamports = BigInt(tx.postBalances[idx]!) - BigInt(tx.preBalances[idx]!);
      if (idx === 0) lamports += BigInt(tx.fee);
    }
    const wsol = deltas.get(SOL_MINT)?.atomic ?? 0n;
    const solChange = Number(lamports + wsol) / 1e9;

    let usdChange = 0;
    for (const m of USD_MINTS) {
      const d = deltas.get(m);
      if (d) usdChange += Number(d.atomic) / 10 ** d.decimals;
    }

    const tokens = [...deltas.entries()].filter(
      ([mint, d]) => mint !== SOL_MINT && !USD_MINTS.has(mint) && d.atomic !== 0n
    );
    if (tokens.length === 0) {
      results.push({ kind: "skip", reason: "no_swap" });
      continue;
    }
    if (tokens.length > 1) {
      results.push({ kind: "skip", reason: "multi_token" });
      continue;
    }
    if (solChange !== 0 && solPriceUsd === null && usdChange === 0) {
      results.push({ kind: "skip", reason: "no_sol_price" });
      continue;
    }

    const quoteUsd = solChange * (solPriceUsd ?? 0) + usdChange;
    const [mint, d] = tokens[0]!;
    const tokenUi = Number(d.atomic) / 10 ** d.decimals;
    const side: "buy" | "sell" | null =
      tokenUi > 0 && quoteUsd < 0 ? "buy" : tokenUi < 0 && quoteUsd > 0 ? "sell" : null;
    if (!side) {
      results.push({ kind: "skip", reason: "direction" });
      continue;
    }
    const volumeUsd = Math.abs(quoteUsd);
    if (volumeUsd < minUsd) {
      results.push({ kind: "skip", reason: "dust" });
      continue;
    }

    const w = tracked.get(wallet)!;
    results.push({
      kind: "trade",
      trade: {
        wallet,
        walletRank: w.rank ?? null,
        tokenAddress: mint,
        tokenSymbol: null, // the chain has no symbols; detect.ts falls back to the address
        side,
        priceUsd: volumeUsd / Math.abs(tokenUi),
        volumeUsd,
        blockTimeMs: receivedAtMs,
        txHash: tx.signature
      }
    });
  }
  return results;
}

// ─── live subscription ───────────────────────────────────────────────────────

export type StreamStats = {
  txs: number;
  trades: number;
  skipped: Record<string, number>;
  reconnects: number;
  lastUpdateMs: number | null;
};

export type WalletStream = {
  stats(): StreamStats;
  /** True when the stream has delivered anything (a slot heartbeat counts) in the last `withinMs`. */
  healthy(withinMs?: number): boolean;
  stop(): void;
};

export async function startWalletStream(opts: {
  endpoint: string;
  xToken: string;
  wallets: Wallet[];
  getSolPrice: () => number | null;
}): Promise<WalletStream> {
  let mod: any;
  try {
    // Package name kept in a variable so bundlers leave the import alone.
    const pkg = "@triton-one/yellowstone-grpc";
    mod = await import(pkg);
  } catch {
    throw new Error(
      "GRPC_ENDPOINT is set but @triton-one/yellowstone-grpc isn't installed. Run: npm install @triton-one/yellowstone-grpc"
    );
  }
  const Client = mod.default?.default ?? mod.default;
  const CONFIRMED = mod.CommitmentLevel?.CONFIRMED ?? 1;

  const tracked = new Map(opts.wallets.map((w) => [w.address, w]));
  const stats: StreamStats = { txs: 0, trades: 0, skipped: {}, reconnects: 0, lastUpdateMs: null };
  let stopped = false;
  let stream: any = null;
  let restartTimer: NodeJS.Timeout | null = null;
  let restartDelayMs = 2_000;

  const request = {
    accounts: {},
    // Slot updates are a cheap heartbeat: they tell us the connection is alive
    // even when no tracked wallet is trading.
    slots: { heartbeat: { filterByCommitment: true } },
    transactions: {
      tracked: {
        vote: false,
        failed: false,
        accountInclude: [...tracked.keys()],
        accountExclude: [],
        accountRequired: []
      }
    },
    transactionsStatus: {},
    blocks: {},
    blocksMeta: {},
    entry: {},
    accountsDataSlice: [],
    commitment: CONFIRMED
  };

  const onUpdate = (update: any) => {
    stats.lastUpdateMs = Date.now();
    if (!update?.transaction) return;
    stats.txs++;
    for (const r of parseTransaction(update.transaction, tracked, opts.getSolPrice())) {
      if (r.kind === "trade") {
        if (buffer.push(r.trade)) stats.trades++;
      } else {
        stats.skipped[r.reason] = (stats.skipped[r.reason] ?? 0) + 1;
      }
    }
  };

  const connect = async () => {
    if (stopped) return;
    try {
      const client = new Client(
        opts.endpoint,
        opts.xToken || undefined,
        { "grpc.max_receive_message_length": 64 * 1024 * 1024 },
        // NoReplay: a trade that happened during an outage is old news for a sniper.
        { backoff: { initialIntervalMs: 1_000, multiplier: 2, maxRetries: 8 }, policy: "NoReplay" }
      );
      await client.connect();
      stream = await client.subscribeWithReconnect(request);
      restartDelayMs = 2_000;
      stats.lastUpdateMs = Date.now(); // the open itself counts as a sign of life
      log.info(`📡 gRPC stream open: watching ${tracked.size} wallets`);
      stream.on("data", (ev: any) => {
        if (ev?.type === "Update") onUpdate(ev.update);
        else if (ev?.type === "Disconnected") {
          stats.reconnects++;
          log.warn("gRPC stream dropped, reconnecting");
        }
      });
      stream.on("error", (e: any) => {
        log.warn(`gRPC stream error: ${String(e?.message ?? e).slice(0, 160)}`);
        scheduleRestart();
      });
      stream.on("end", () => scheduleRestart());
      stream.on("close", () => scheduleRestart());
    } catch (e: any) {
      log.warn(`gRPC connect failed: ${String(e?.message ?? e).slice(0, 160)}`);
      scheduleRestart();
    }
  };

  // The client retries on its own; this covers the case where its retry budget
  // runs out or the first connect fails.
  const scheduleRestart = () => {
    if (stopped || restartTimer) return;
    try {
      stream?.destroy?.();
    } catch {
      /* already closed */
    }
    stream = null;
    stats.reconnects++;
    const delay = restartDelayMs;
    restartDelayMs = Math.min(restartDelayMs * 2, 60_000);
    log.warn(`gRPC stream restarting in ${Math.round(delay / 1000)}s`);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      void connect();
    }, delay);
  };

  await connect();

  return {
    stats: () => ({ ...stats, skipped: { ...stats.skipped } }),
    healthy: (withinMs = 30_000) => stats.lastUpdateMs !== null && Date.now() - stats.lastUpdateMs < withinMs,
    stop: () => {
      stopped = true;
      if (restartTimer) clearTimeout(restartTimer);
      try {
        stream?.destroy?.();
      } catch {
        /* already closed */
      }
    }
  };
}
