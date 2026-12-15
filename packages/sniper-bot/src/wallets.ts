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

export async function loadWallets(opts: {
  dataDir: string;
  apiUrl: string;
  topN: number;
  forceRefresh?: boolean;
}): Promise<Wallet[]> {
  const cachePath = path.join(opts.dataDir, "wallets.json");

  if (!opts.forceRefresh) {
    try {
      const txt = await fs.readFile(cachePath, "utf8");
      const cache = JSON.parse(txt) as CacheShape;
      const age = Date.now() - cache.fetchedAtMs;
      if (age < CACHE_TTL_MS && cache.wallets?.length > 0) {
        log.info(`📂 wallet universe: ${cache.wallets.length} wallets (cached, ${Math.round(age / 3600000)}h old)`);
        return cache.wallets;
      }
    } catch {
      /* no cache yet */
    }
  }

  log.info(`🌐 fetching wallet universe from ${opts.apiUrl}/api/wallets ...`);
  let resp: Response;
  try {
    resp = await fetchWithTimeout(`${opts.apiUrl}/api/wallets?limit=${opts.topN}`);
  } catch (e: any) {
    throw new Error(`wallet universe fetch failed: ${e?.message}`);
  }
  if (!resp.ok) {
    throw new Error(`wallet universe fetch returned HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as { wallets?: Wallet[]; data?: Wallet[] };
  const raw = json.wallets || json.data || [];
  if (!raw.length) {
    throw new Error("wallet universe came back empty — site API may be down");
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
