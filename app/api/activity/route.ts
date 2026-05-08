import { NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const revalidate = 10;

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

export async function GET() {
  const sb = publicClient();
  if (!sb) return NextResponse.json({ items: [] });
  const { data } = await sb
    .from("trades")
    .select("wallet, side, token_address, token_symbol, volume_usd, block_time, wallets!inner(label, rank)")
    .gte("volume_usd", 50)
    .not("token_address", "in", `(${EXCLUDED_TOKENS.map((a) => `"${a}"`).join(",")})`)
    .order("block_time", { ascending: false })
    .limit(80);

  const items =
    data
      ?.filter((t: any) => {
        if (!t.token_symbol || isQuoteSymbol(t.token_symbol)) return false;
        // Reject address-slice fallback symbols (e.g. "GxFAdw" for an address starting with "GxFAdw...")
        if (t.token_address?.toLowerCase().startsWith(t.token_symbol.toLowerCase()) && t.token_symbol.length <= 8) return false;
        return true;
      })
      .slice(0, 40)
      .map((t: any) => ({
        wallet: t.wallet,
        wallet_label: t.wallets?.label || null,
        wallet_rank: t.wallets?.rank || null,
        side: t.side,
        token_address: t.token_address,
        token_symbol: t.token_symbol,
        volume_usd: t.volume_usd,
        block_time: t.block_time
      })) || [];

  return NextResponse.json({ items });
}
