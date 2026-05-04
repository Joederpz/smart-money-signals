import { config } from "dotenv";
config({ path: ".env.local" });
import { adminClient } from "../lib/db";

async function main() {
  const sb = adminClient();

  const { count: wallets } = await sb.from("wallets").select("*", { count: "exact", head: true });
  const { count: trades } = await sb.from("trades").select("*", { count: "exact", head: true });
  const { count: buys } = await sb.from("trades").select("*", { count: "exact", head: true }).eq("side", "buy");

  console.log(`Wallets: ${wallets}, Trades: ${trades}, Buys: ${buys}`);

  for (const days of [1, 3, 7, 30]) {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const { data } = await sb
      .from("trades")
      .select("token_address, token_symbol, wallet")
      .eq("side", "buy")
      .gte("block_time", since);

    const byToken = new Map<string, Set<string>>();
    const symByToken = new Map<string, string>();
    for (const r of data || []) {
      if (!byToken.has(r.token_address)) byToken.set(r.token_address, new Set());
      byToken.get(r.token_address)!.add(r.wallet);
      if (r.token_symbol) symByToken.set(r.token_address, r.token_symbol);
    }
    const candidates = Array.from(byToken.entries())
      .filter(([_, s]) => s.size >= 2)
      .sort((a, b) => b[1].size - a[1].size);
    console.log(`\nTokens with 2+ buyers in last ${days}d: ${candidates.length}`);
    for (const [t, buyers] of candidates.slice(0, 5)) {
      console.log(`  ${symByToken.get(t) || t.slice(0, 8)}: ${buyers.size} buyers`);
    }
  }

  // Earliest and latest trade timestamps
  const { data: earliest } = await sb.from("trades").select("block_time").order("block_time", { ascending: true }).limit(1);
  const { data: latest } = await sb.from("trades").select("block_time").order("block_time", { ascending: false }).limit(1);
  console.log(`\nTrade time range: ${earliest?.[0]?.block_time} → ${latest?.[0]?.block_time}`);
}
main();
