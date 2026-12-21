/**
 * Records what the bot sees, for offline replay (replay.ts).
 *
 * One JSON line per event in DATA_DIR/record/YYYY-MM-DD.jsonl (UTC day):
 *   {"t":…,"e":"trade","w":wallet,"tk":token,"s":"buy"|"sell","p":priceUsd,"v":volumeUsd}
 *   {"t":…,"e":"signal","tk":token,"sym":…,"kind":…,"score":…,"buyers":[…],"entry":avgEntryUsd,"first":firstBuyMs,"vol":hourlyVolPct,"tx5":[buys,sells],"tx1":[buys,sells],"cr":creator,"p":price,"safe":bool}
 *   {"t":…,"e":"price","tk":token,"p":priceUsd}
 * `t` is milliseconds since the epoch. A signal starts a watch on its token, so
 * prices keep being sampled for every signal, bought or not, until the watch
 * ends. That is what lets a replay try other settings on the same signals.
 */
import { promises as fs } from "fs";
import path from "path";
import type { Trade } from "./poll.js";
import type { TxnCounts } from "./volatility.js";

export type RecordedSignal = {
  token: string;
  symbol: string;
  kind: string;
  score: number;
  buyers?: string[];
  avgEntryUsd?: number | null;
  firstBuyMs?: number;
  volPct?: number | null;
  /** DexScreener buy/sell counts of the main pair (5 minutes and 1 hour). */
  txns?: TxnCounts | null;
  /** The wallet that launched the token, when found (creator.ts). */
  creator?: string | null;
  price?: number | null;
  /** Rug-check verdict at the time (absent when SAFETY_CHECKS=false). */
  safe?: boolean;
  unsafe?: string[];
};

export type Recorder = {
  trade(t: Trade): void;
  signal(s: RecordedSignal, atMs?: number): void;
  price(token: string, price: number, atMs?: number): void;
  /** Tokens whose watch is still running and that are due for a price sample. */
  due(nowMs?: number): string[];
  /** Waits for queued lines to reach the disk. */
  flush(): Promise<void>;
};

export function createRecorder(opts: { dir: string; watchMin: number; sampleSec: number; maxWatch: number }): Recorder {
  const watch = new Map<string, { until: number; lastSample: number }>();
  let queue: string[] = [];
  let writing: Promise<void> = Promise.resolve();
  let dirReady: Promise<unknown> | null = null;

  const fileFor = (ms: number) => path.join(opts.dir, `${new Date(ms).toISOString().slice(0, 10)}.jsonl`);

  function push(ev: Record<string, unknown>): void {
    queue.push(JSON.stringify(ev));
    if (queue.length === 1) writing = writing.then(drain);
  }

  async function drain(): Promise<void> {
    if (!dirReady) dirReady = fs.mkdir(opts.dir, { recursive: true }).catch(() => {});
    await dirReady;
    while (queue.length) {
      const lines = queue;
      queue = [];
      // Group by day file (a batch can straddle midnight UTC)
      const byFile = new Map<string, string[]>();
      for (const l of lines) {
        const t = JSON.parse(l).t as number;
        const f = fileFor(t);
        const arr = byFile.get(f) ?? [];
        arr.push(l);
        byFile.set(f, arr);
      }
      for (const [f, ls] of byFile) await fs.appendFile(f, ls.join("\n") + "\n").catch(() => {});
    }
  }

  return {
    trade(t) {
      push({ t: t.blockTimeMs, e: "trade", w: t.wallet, tk: t.tokenAddress, s: t.side, p: t.priceUsd, v: t.volumeUsd });
    },
    signal(s, atMs = Date.now()) {
      push({
        t: atMs,
        e: "signal",
        tk: s.token,
        sym: s.symbol,
        kind: s.kind,
        score: s.score,
        buyers: s.buyers,
        entry: s.avgEntryUsd ?? undefined,
        first: s.firstBuyMs,
        vol: s.volPct ?? undefined,
        tx5: s.txns?.m5 ? [s.txns.m5.buys, s.txns.m5.sells] : undefined,
        tx1: s.txns?.h1 ? [s.txns.h1.buys, s.txns.h1.sells] : undefined,
        cr: s.creator ?? undefined,
        p: s.price ?? undefined,
        safe: s.safe,
        unsafe: s.unsafe?.length ? s.unsafe : undefined
      });
      const until = atMs + opts.watchMin * 60_000;
      const cur = watch.get(s.token);
      if (cur) cur.until = Math.max(cur.until, until);
      else if (watch.size < opts.maxWatch) watch.set(s.token, { until, lastSample: s.price ? atMs : 0 });
    },
    price(token, price, atMs = Date.now()) {
      push({ t: atMs, e: "price", tk: token, p: price });
      const w = watch.get(token);
      if (w) w.lastSample = atMs;
    },
    due(nowMs = Date.now()) {
      const out: string[] = [];
      for (const [tk, w] of watch) {
        if (nowMs > w.until) {
          watch.delete(tk);
          continue;
        }
        if (nowMs - w.lastSample >= opts.sampleSec * 1000) out.push(tk);
      }
      return out;
    },
    async flush() {
      await writing;
      if (queue.length) {
        writing = writing.then(drain);
        await writing;
      }
    }
  };
}
