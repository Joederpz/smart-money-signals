/**
 * AI-generated wallet biography from trade history.
 * Cached per wallet on the wallets row meta.
 */
import { NextResponse } from "next/server";
import { publicClient, adminClient, isConfigured } from "@/lib/db";

export const revalidate = 600;

const SYS = `You are an on-chain analyst. Given a Solana wallet's recent trade pattern, write a 2-sentence "biography" describing their style:
- specialty (memecoins / pump.fun / liquidity provision / arbitrage / etc.)
- typical hold period
- bias (early-stage, late-stage, contrarian, etc.)
Be concrete with numbers. No hedging language. No emoji.`;

export async function GET(req: Request, { params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!isConfigured()) return NextResponse.json({ bio: null });

  const sb = publicClient()!;
  const { data: trades } = await sb
    .from("trades")
    .select("side, token_symbol, volume_usd, price_usd, block_time")
    .eq("wallet", address)
    .order("block_time", { ascending: false })
    .limit(100);

  if (!trades || trades.length < 5) {
    return NextResponse.json({ bio: "Not enough trade history to analyze." });
  }

  const buys = trades.filter((t: any) => t.side === "buy");
  const sells = trades.filter((t: any) => t.side === "sell");
  const totalVol = trades.reduce((s: number, t: any) => s + (t.volume_usd || 0), 0);
  const symbols = Array.from(new Set(trades.map((t: any) => t.token_symbol).filter(Boolean))).slice(0, 10);
  const span =
    trades.length > 1
      ? (new Date(trades[0].block_time).getTime() - new Date(trades[trades.length - 1].block_time).getTime()) /
        (24 * 3600 * 1000)
      : 0;

  // Estimate hold period from buy→sell pairs
  const holds: number[] = [];
  for (const sell of sells) {
    const sellTime = new Date(sell.block_time).getTime();
    const matchingBuy = buys.find(
      (b: any) =>
        b.token_symbol === sell.token_symbol &&
        new Date(b.block_time).getTime() < sellTime
    );
    if (matchingBuy) {
      holds.push((sellTime - new Date(matchingBuy.block_time).getTime()) / 3600000);
    }
  }
  const medianHold = holds.length ? holds.sort((a, b) => a - b)[Math.floor(holds.length / 2)] : null;

  const summary = `Wallet ${address.slice(0, 8)}…
- ${trades.length} trades over ${span.toFixed(1)} days
- ${buys.length} buys / ${sells.length} sells
- total volume: $${Math.round(totalVol).toLocaleString()}
- typical tokens: ${symbols.join(", ")}
- median hold (closed positions): ${medianHold ? `${medianHold.toFixed(1)}h` : "n/a"}`;

  let bio: string;
  if (process.env.GROQ_API_KEY) {
    try {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${process.env.GROQ_API_KEY}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: "llama-3.3-70b-versatile",
          max_tokens: 160,
          temperature: 0.3,
          messages: [
            { role: "system", content: SYS },
            { role: "user", content: summary }
          ]
        })
      });
      const j = (await res.json()) as { choices?: Array<{ message: { content: string } }> };
      bio = j.choices?.[0]?.message?.content?.trim() || ruleBio(buys.length, sells.length, medianHold, symbols);
    } catch {
      bio = ruleBio(buys.length, sells.length, medianHold, symbols);
    }
  } else {
    bio = ruleBio(buys.length, sells.length, medianHold, symbols);
  }

  // Cache bio to a dedicated column — never overwrite the label (that's a human-set name)
  try {
    await adminClient().from("wallets").update({ bio: bio }).eq("address", address);
  } catch {}

  return NextResponse.json({ bio, summary });
}

function ruleBio(
  buys: number,
  sells: number,
  medianHold: number | null,
  symbols: string[]
): string {
  const ratio = buys / Math.max(1, sells);
  const stance = ratio > 1.3 ? "accumulator" : ratio < 0.7 ? "distributor" : "balanced trader";
  const speed =
    medianHold == null
      ? "varied hold patterns"
      : medianHold < 1
      ? "scalper (sub-1h holds)"
      : medianHold < 6
      ? "intraday trader"
      : medianHold < 48
      ? "swing trader"
      : "position holder";
  return `${stance} with ${speed}. Recent focus: ${symbols.slice(0, 5).join(", ")}.`;
}
