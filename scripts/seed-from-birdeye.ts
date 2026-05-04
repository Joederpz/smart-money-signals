/**
 * Pull top traders from Birdeye gainers-losers leaderboard and seed them.
 * Much better than hardcoded wallets — these have real recent activity.
 */
import { config } from "dotenv";
config({ path: ".env.local" });

import { adminClient } from "../lib/db";

const BIRDEYE = "https://public-api.birdeye.so";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchTopTraders(timeframe: "1W" | "1M" = "1W", pages = 5) {
  // Birdeye caps limit at 10 per call; paginate
  const all: Array<{ address: string; pnl: number; volume: number; trade_count: number }> = [];
  for (let p = 0; p < pages; p++) {
    const offset = p * 10;
    const url = `${BIRDEYE}/trader/gainers-losers?type=${timeframe}&sort_by=PnL&sort_type=desc&offset=${offset}&limit=10`;
    const res = await fetch(url, {
      headers: {
        "x-api-key": process.env.BIRDEYE_API_KEY!,
        "x-chain": "solana",
        accept: "application/json"
      }
    });
    if (!res.ok) {
      throw new Error(`Birdeye ${res.status}: ${await res.text()}`);
    }
    const j = (await res.json()) as { data: { items: Array<{ address: string; pnl: number; volume: number; trade_count: number }> } };
    const items = j.data?.items || [];
    all.push(...items);
    if (items.length < 10) break;
    await sleep(1200);
  }
  return all;
}

async function main() {
  console.log("Fetching top traders from Birdeye…");
  const today = await fetchTopTraders("today" as any, 5).catch(() => []);
  const week = await fetchTopTraders("1W", 5);
  const month = await fetchTopTraders("1M", 5).catch(() => []);
  const yesterday = await fetchTopTraders("yesterday" as any, 5).catch(() => []);

  // Merge & dedupe, prefer most recent stats
  const map = new Map<string, { pnl: number; trades: number }>();
  for (const t of month) map.set(t.address, { pnl: t.pnl, trades: t.trade_count });
  for (const t of yesterday) map.set(t.address, { pnl: t.pnl, trades: t.trade_count });
  for (const t of week) map.set(t.address, { pnl: t.pnl, trades: t.trade_count });
  for (const t of today) map.set(t.address, { pnl: t.pnl, trades: t.trade_count });

  const sorted = Array.from(map.entries())
    .sort((a, b) => b[1].pnl - a[1].pnl)
    .slice(0, 200);

  const rows = sorted.map(([address, stats], i) => ({
    address,
    label: `Top trader · 7d PnL $${(stats.pnl / 1000).toFixed(1)}k`,
    pnl_30d_usd: Math.round(stats.pnl),
    trades_30d: stats.trades,
    rank: i + 1,
    last_polled_at: null
  }));

  const sb = adminClient();
  const { error } = await sb.from("wallets").upsert(rows, { onConflict: "address" });
  if (error) {
    console.error(error);
    process.exit(1);
  }
  console.log(`Seeded ${rows.length} top traders from Birdeye leaderboard.`);
  console.log("Top 5:", rows.slice(0, 5).map((r) => `${r.address.slice(0, 8)}… ($${r.pnl_30d_usd.toLocaleString()})`).join(", "));
}

main();
