/**
 * Wallet universe loader. Standalone-mode bot polls these wallets directly
 * via Birdeye's trader endpoint — no dependency on the site's signal API.
 *
 * Strategy: fetch once from /api/v1/wallets, cache to data/wallets.json,
 * refresh once a day. Cap at TOP_N (default 100) ranked by 30d PnL — covers
 * ~90% of the signal value with a fraction of the CU spend.
 */
import { promises as fs } from "fs";
import path from "path";
import { log } from "./log.js";
import { fetchWithTimeout } from "./http.js";

export type Wallet = {
  address: string;
  label?: string | null;
  rank?: number | null;
  pnl_30d_usd?: number | null;
};

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

type CacheShape = { fetchedAtMs: number; wallets: Wallet[] };

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Read a local wallet list. Accepts a JSON array of addresses, an array of
 * {address, rank?, label?} objects, or {wallets: [...]}. Rank defaults to the
 * position in the file (1 = first).
 */
export async function loadWalletsFile(file: string): Promise<Wallet[]> {
  const parsed = JSON.parse(await fs.readFile(file, "utf8")) as unknown;
  const list = Array.isArray(parsed) ? parsed : (parsed as { wallets?: unknown[] })?.wallets;
  if (!Array.isArray(list)) throw new Error(`${file} must hold a JSON array of wallet addresses`);
  const out: Wallet[] = [];
  const seen = new Set<string>();
  list.forEach((item, i) => {
    const w: Wallet = typeof item === "string" ? { address: item } : { ...(item as Wallet) };
    if (!w.address || !SOLANA_ADDRESS.test(w.address) || seen.has(w.address)) return;
    seen.add(w.address);
    out.push({ ...w, rank: w.rank ?? i + 1 });
  });
  if (!out.length) throw new Error(`${file} has no valid Solana addresses`);
  return out;
}

export async function loadWallets(opts: {
  dataDir: string;
  apiUrl: string;
  topN: number;
  forceRefresh?: boolean;
  walletsFile?: string;
}): Promise<Wallet[]> {
  if (opts.walletsFile) {
    const wallets = (await loadWalletsFile(opts.walletsFile)).slice(0, opts.topN);
    log.info(`📂 wallet universe: ${wallets.length} wallets from ${opts.walletsFile}`);
    return wallets;
  }

  const cachePath = path.join(opts.dataDir, "wallets.json");
  let stale: CacheShape | null = null;

  try {
    const txt = await fs.readFile(cachePath, "utf8");
    const cache = JSON.parse(txt) as CacheShape;
    const age = Date.now() - cache.fetchedAtMs;
    if (cache.wallets?.length > 0) {
      if (!opts.forceRefresh && age < CACHE_TTL_MS) {
        log.info(`📂 wallet universe: ${cache.wallets.length} wallets (cached, ${Math.round(age / 3600000)}h old)`);
        return cache.wallets;
      }
      stale = cache;
    }
  } catch {
    /* no cache yet */
  }

  // If the site is down, an old list beats no list.
  const useStale = (why: string): Wallet[] => {
    if (!stale) throw new Error(why);
    const ageH = Math.round((Date.now() - stale.fetchedAtMs) / 3600000);
    log.warn(`${why} — using the cached wallet list from ${ageH}h ago (${stale.wallets.length} wallets)`);
    return stale.wallets;
  };

  log.info(`🌐 fetching wallet universe from ${opts.apiUrl}/api/wallets ...`);
  let resp: Response;
  try {
    resp = await fetchWithTimeout(`${opts.apiUrl}/api/wallets?limit=${opts.topN}`);
  } catch (e: any) {
    return useStale(`wallet universe fetch failed: ${e?.message}`);
  }
  if (!resp.ok) {
    return useStale(`wallet universe fetch returned HTTP ${resp.status}`);
  }
  let json: { wallets?: Wallet[]; data?: Wallet[] };
  try {
    json = (await resp.json()) as { wallets?: Wallet[]; data?: Wallet[] };
  } catch {
    return useStale("wallet universe response wasn't JSON");
  }
  const raw = json.wallets || json.data || [];
  if (!raw.length) {
    return useStale("wallet universe came back empty — site API may be down");
  }
  // Sort by PnL desc, take top N
  const sorted = raw
    .filter((w) => w.address)
    .sort((a, b) => (b.pnl_30d_usd ?? 0) - (a.pnl_30d_usd ?? 0))
    .slice(0, opts.topN);

  await fs.mkdir(opts.dataDir, { recursive: true });
  const cache: CacheShape = { fetchedAtMs: Date.now(), wallets: sorted };
  await fs.writeFile(cachePath, JSON.stringify(cache, null, 2));
  log.info(`💾 wallet universe: ${sorted.length} wallets cached to ${cachePath}`);
  return sorted;
}
