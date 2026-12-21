/**
 * Free wallet feed over the standard Solana RPC websocket.
 *
 * Same job as the Yellowstone gRPC stream (stream.ts), with nothing to pay for:
 * one `logsSubscribe` per tracked wallet tells us the moment a transaction
 * mentioning it is confirmed, then one `getTransaction` call fetches its
 * balance changes, which go through the same parser and into the same buffer.
 *
 * Works on any RPC that offers websockets, including the free Helius plan and
 * the public mainnet endpoint (fine for testing, rate-limited, not meant for
 * production). Each trade costs one RPC request; requests are throttled to
 * RPC_MAX_RPS so a busy wallet can't get the bot rate-limited.
 */
import { log } from "./log.js";
import { fetchWithTimeout } from "./http.js";
import { buffer } from "./poll.js";
import { parseNormalized, type NormalizedTx, type TokenBalanceLike, type WalletStream, type StreamStats } from "./stream.js";
import type { Wallet } from "./wallets.js";

/** https://x → wss://x, http://x → ws://x. Helius and most providers use the same URL for both. */
export function toWsUrl(httpUrl: string): string {
  return httpUrl.replace(/^http(s?):\/\//i, (_m, s) => `ws${s}://`);
}

type RpcTx = {
  transaction?: { signatures?: string[]; message?: { accountKeys?: Array<string | { pubkey: string }> } };
  meta?: {
    err: unknown;
    fee: number;
    preBalances: number[];
    postBalances: number[];
    preTokenBalances?: TokenBalanceLike[];
    postTokenBalances?: TokenBalanceLike[];
    loadedAddresses?: { writable?: string[]; readonly?: string[] };
  } | null;
} | null;

/** getTransaction (encoding "json") result → NormalizedTx. */
export function fromRpc(signature: string, tx: RpcTx): NormalizedTx | null {
  const meta = tx?.meta;
  const keys = tx?.transaction?.message?.accountKeys;
  if (!meta || !keys) return null;
  return {
    signature,
    failed: meta.err !== null && meta.err !== undefined,
    accountKeys: [
      ...keys.map((k) => (typeof k === "string" ? k : k.pubkey)),
      ...(meta.loadedAddresses?.writable ?? []),
      ...(meta.loadedAddresses?.readonly ?? [])
    ],
    fee: meta.fee,
    preBalances: meta.preBalances,
    postBalances: meta.postBalances,
    preTokenBalances: meta.preTokenBalances ?? [],
    postTokenBalances: meta.postTokenBalances ?? []
  };
}

async function getWebSocketClass(): Promise<any> {
  if (typeof (globalThis as any).WebSocket === "function") return (globalThis as any).WebSocket;
  try {
    const pkg = "ws";
    const mod: any = await import(pkg);
    return mod.WebSocket ?? mod.default;
  } catch {
    throw new Error("The free RPC feed needs Node 22 or newer (built-in WebSocket), or `npm install ws` on Node 20.");
  }
}

export async function startRpcFeed(opts: {
  rpcUrl: string;
  wsUrl?: string;
  wallets: Wallet[];
  getSolPrice: () => number | null;
  maxRps?: number;
}): Promise<WalletStream> {
  const WS = await getWebSocketClass();
  const wsUrl = opts.wsUrl || toWsUrl(opts.rpcUrl);
  const tracked = new Map(opts.wallets.map((w) => [w.address, w]));
  const stats: StreamStats = { txs: 0, trades: 0, skipped: {}, reconnects: 0, lastUpdateMs: null };
  const skip = (reason: string) => (stats.skipped[reason] = (stats.skipped[reason] ?? 0) + 1);

  let stopped = false;
  let socket: any = null;
  let open = false;
  let restartTimer: NodeJS.Timeout | null = null;
  let restartDelayMs = 2_000;
  let keepAlive: NodeJS.Timeout | null = null;

  // ── getTransaction queue, throttled ──
  const minGapMs = Math.ceil(1000 / Math.max(1, opts.maxRps ?? 5));
  const MAX_QUEUE = 500;
  const queue: Array<{ sig: string; receivedAtMs: number; tries: number }> = [];
  const seen = new Map<string, number>(); // signature → first-seen ms (dedup across wallets)
  let draining = false;

  const fetchTx = async (sig: string): Promise<RpcTx> => {
    const r = await fetchWithTimeout(opts.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTransaction",
        params: [sig, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]
      })
    });
    if (r.status === 429) throw new Error("429");
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = (await r.json()) as { result?: RpcTx; error?: { message?: string } };
    if (j.error) throw new Error(j.error.message ?? "rpc error");
    return j.result ?? null;
  };

  const drain = async () => {
    if (draining) return;
    draining = true;
    try {
      while (queue.length && !stopped) {
        const job = queue.shift()!;
        let tx: RpcTx = null;
        try {
          tx = await fetchTx(job.sig);
        } catch (e: any) {
          if (String(e?.message).includes("429")) skip("rate_limited");
          else skip("fetch_error");
        }
        if (!tx) {
          // The node can lag a moment behind the notification; try a couple more times.
          if (job.tries < 3) setTimeout(() => { queue.push({ ...job, tries: job.tries + 1 }); void drain(); }, 1_000 * (job.tries + 1));
          else skip("tx_not_found");
        } else {
          const norm = fromRpc(job.sig, tx);
          if (!norm) skip("no_swap");
          else {
            for (const r of parseNormalized(norm, tracked, opts.getSolPrice(), job.receivedAtMs)) {
              if (r.kind === "trade") {
                if (buffer.push(r.trade)) stats.trades++;
              } else skip(r.reason);
            }
          }
        }
        await new Promise((res) => setTimeout(res, minGapMs));
      }
    } finally {
      draining = false;
    }
  };

  const enqueue = (sig: string) => {
    const now = Date.now();
    if (seen.has(sig)) return;
    seen.set(sig, now);
    if (seen.size > 20_000) {
      for (const [k, t] of seen) if (now - t > 10 * 60_000) seen.delete(k);
    }
    stats.txs++;
    if (queue.length >= MAX_QUEUE) {
      queue.shift();
      skip("queue_full");
    }
    queue.push({ sig, receivedAtMs: now, tries: 0 });
    void drain();
  };

  // ── websocket ──
  const subIdToRequest = new Map<number, number>(); // subscription id → request id (for bookkeeping only)

  const connect = () => {
    if (stopped) return;
    let ws: any;
    try {
      ws = new WS(wsUrl);
    } catch (e: any) {
      log.warn(`RPC websocket failed to open: ${String(e?.message ?? e).slice(0, 160)}`);
      scheduleRestart();
      return;
    }
    socket = ws;
    ws.onopen = () => {
      open = true;
      restartDelayMs = 2_000;
      stats.lastUpdateMs = Date.now();
      let id = 0;
      for (const addr of tracked.keys()) {
        ws.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: ++id,
            method: "logsSubscribe",
            params: [{ mentions: [addr] }, { commitment: "confirmed" }]
          })
        );
      }
      log.info(`📡 free RPC feed open: watching ${tracked.size} wallets`);
      // Providers drop idle sockets (Helius after 10 minutes). Send something
      // every 50s: a ping frame where the client supports it, else a tiny request.
      if (keepAlive) clearInterval(keepAlive);
      keepAlive = setInterval(() => {
        try {
          if (typeof ws.ping === "function") ws.ping();
          else ws.send(JSON.stringify({ jsonrpc: "2.0", id: "keepalive", method: "getHealth" }));
        } catch {
          /* socket closing; onclose handles it */
        }
      }, 50_000);
      keepAlive.unref?.();
    };
    ws.onmessage = (ev: any) => {
      stats.lastUpdateMs = Date.now();
      let msg: any;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
      } catch {
        return;
      }
      if (typeof msg.result === "number" && typeof msg.id === "number") {
        subIdToRequest.set(msg.result, msg.id);
        return;
      }
      if (msg.id === "keepalive") return;
      if (msg.error) {
        log.warn(`RPC websocket: ${String(msg.error?.message ?? "error").slice(0, 160)}`);
        return;
      }
      if (msg.method === "logsNotification") {
        const v = msg.params?.result?.value;
        if (!v?.signature) return;
        if (v.err) {
          skip("failed");
          return;
        }
        enqueue(v.signature);
      }
    };
    ws.onerror = (e: any) => {
      log.warn(`RPC websocket error: ${String(e?.message ?? e?.error?.message ?? "connection error").slice(0, 160)}`);
    };
    ws.onclose = () => {
      open = false;
      if (keepAlive) clearInterval(keepAlive);
      keepAlive = null;
      if (socket === ws) scheduleRestart();
    };
  };

  const scheduleRestart = () => {
    if (stopped || restartTimer) return;
    socket = null;
    open = false;
    subIdToRequest.clear();
    stats.reconnects++;
    const delay = restartDelayMs;
    restartDelayMs = Math.min(restartDelayMs * 2, 60_000);
    log.warn(`free RPC feed reconnecting in ${Math.round(delay / 1000)}s`);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      connect();
    }, delay);
  };

  connect();

  return {
    stats: () => ({ ...stats, skipped: { ...stats.skipped } }),
    // A quiet socket is normal when tracked wallets aren't trading, so health is
    // "the socket is open", not "a message arrived recently".
    healthy: () => open,
    stop: () => {
      stopped = true;
      if (restartTimer) clearTimeout(restartTimer);
      if (keepAlive) clearInterval(keepAlive);
      try {
        socket?.close();
      } catch {
        /* already closed */
      }
    }
  };
}
