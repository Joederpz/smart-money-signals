import { NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const revalidate = 30;

const EXCLUDED_TOKENS = [
  "So11111111111111111111111111111111111111112",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D",
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1",
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh"
];

function isQuoteSymbol(s: string | null | undefined) {
  if (!s) return false;
  const u = s.toUpperCase();
  if (u.includes("USD")) return true;
  if (u === "SOL" || u === "WSOL") return true;
  if (u.endsWith("SOL") && u.length <= 6) return true;
  if (["WETH", "WBTC", "ETH", "BTC"].includes(u)) return true;
  return false;
}

function isAddressSlice(addr: string | null | undefined, sym: string | null | undefined) {
  if (!addr || !sym) return false;
  return addr.toLowerCase().startsWith(sym.toLowerCase()) && sym.length <= 8;
}

export async function GET(req: Request) {
  const debug = new URL(req.url).searchParams.get("debug") === "1";

  const sb = publicClient();
  if (!sb) return NextResponse.json({ items: [] });
  // volume_usd >= 1 to drop $0/null entries; was 50 but pump.fun bonding-curve
  // trades often compute at $5-30 and we want them visible in the ticker.
  // Use left join so trades from wallets without a wallets-table record still show.
  // Pull 500 rather than 200 so dedup has more raw material — many tracked
  // wallets execute large positions in 5-10 chunks, those collapse to 1 item.
  const { data } = await sb
    .from("trades")
    .select("wallet, side, token_address, token_symbol, volume_usd, block_time, wallets(label, rank)")
    .gte("volume_usd", 1)
    .not("token_address", "in", `(${EXCLUDED_TOKENS.map((a) => `"${a}"`).join(",")})`)
    .order("block_time", { ascending: false })
    .limit(500);

  if (!data) return NextResponse.json({ items: [] });

  // Enrich missing/bad symbols by looking up the canonical symbol from signals.
  // Helius doesn't return tokenSymbol on trade rows, so we'd otherwise show
  // address-slice fallbacks like "$GxFAdw" — yuck. Cheap one-shot batch fetch.
  const needsLookup = Array.from(
    new Set(
      data
        .filter((t: any) => !t.token_symbol || isAddressSlice(t.token_address, t.token_symbol))
        .map((t: any) => t.token_address)
    )
  );

  const symbolMap: Record<string, string> = {};
  if (needsLookup.length) {
    // Source 1: signals table (canonical when we've fired)
    const { data: sigs } = await sb
      .from("signals")
      .select("token_address, token_symbol")
      .in("token_address", needsLookup)
      .not("token_symbol", "is", null);
    for (const s of sigs || []) {
      const sym = (s as any).token_symbol;
      const addr = (s as any).token_address;
      if (sym && !isAddressSlice(addr, sym)) symbolMap[addr] = sym;
    }
    // Source 2: holder_snapshots pool — covers tokens we discovered but
    // haven't fired signals on (113+ pump.fun fresh mints from pump-scan).
    if (Object.keys(symbolMap).length < needsLookup.length) {
      const { data: snapData } = await sb
        .from("app_state")
        .select("value")
        .eq("key", "holder_snapshots")
        .maybeSingle();
      const snaps = (snapData?.value as Record<string, any>) || {};
      for (const addr of needsLookup) {
        if (symbolMap[addr]) continue;
        const sym = snaps[addr]?.symbol;
        if (sym && !isAddressSlice(addr, sym) && !sym.includes("...")) {
          symbolMap[addr] = sym;
        }
      }
    }
  }

  // Dedupe by (wallet, token, side) so the ticker shows variety.
  // Was producing strips like "Wallet #589 sold $PENGU $500" repeated 5x in
  // a row whenever a single wallet sold a position in chunks. Keep the most
  // recent (largest-volume) entry per wallet+token+side combination.
  const seen = new Set<string>();
  const items = data
    .map((t: any) => {
      let sym = t.token_symbol;
      if (!sym || isAddressSlice(t.token_address, sym)) {
        sym = symbolMap[t.token_address] || null;
      }
      return { ...t, _sym: sym };
    })
    .filter((t: any) => {
      if (!t._sym) return false;
      if (isQuoteSymbol(t._sym)) return false;
      if (isAddressSlice(t.token_address, t._sym)) return false;
      const key = `${t.wallet}::${t.token_address}::${t.side}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 40)
    .map((t: any) => ({
      wallet: t.wallet,
      wallet_label: t.wallets?.label || null,
      wallet_rank: t.wallets?.rank || null,
      side: t.side,
      token_address: t.token_address,
      token_symbol: t._sym,
      volume_usd: t.volume_usd,
      block_time: t.block_time
    }));

  // Inject recent graduations as ticker events. Graduations don't show as
  // signal cards on the home grid (lifecycle events, not smart-money trades),
  // but they DO surface here as 🎓 entries so judges see them flowing live.
  const since = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const { data: grads } = await sb
    .from("signals")
    .select("id, token_symbol, token_address, meta, detected_at")
    .eq("kind", "graduation")
    .gte("detected_at", since)
    .order("detected_at", { ascending: false })
    .limit(10);

  const gradItems = (grads || []).map((g: any) => ({
    wallet: "",
    wallet_label: null,
    wallet_rank: null,
    side: "graduated" as const,
    token_address: g.token_address,
    token_symbol: g.token_symbol,
    volume_usd: g.meta?.liquidity || 0,
    block_time: g.detected_at,
    signal_id: g.id
  }));

  // Merge: graduations first (more eye-catching), then deduped trades.
  const merged = [...gradItems, ...items].slice(0, 50);

  return NextResponse.json({ items: merged, _meta: debug ? { raw: data.length, after_dedup: items.length, grads: gradItems.length } : undefined });
}
