/**
 * One-time repair: reset wallet labels that were corrupted by the bio API.
 * Bio-corrupted labels are sentences (contain ". " mid-text or length > 35 with a period).
 * Resets them to "Rank #{rank} Wallet" or "Wallet {address[:8]}".
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const cronOk = process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`;
  const debugOk = process.env.DEBUG_KEY && auth === `Bearer ${process.env.DEBUG_KEY}`;
  if (!cronOk && !debugOk && (process.env.CRON_SECRET || process.env.DEBUG_KEY)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const sb = adminClient();
  const { data: wallets } = await sb.from("wallets").select("address, label, rank");
  if (!wallets) return NextResponse.json({ fixed: 0 });

  const BIO_KEYWORDS = ["specialist", "accumulator", "distributor", "scalper", "swing trader", "intraday trader", "position hold", "Recent focus:", "memecoins", "memecoin", "pump.fun", "arbitrage"];
  const corrupted = (wallets as any[]).filter((w) => {
    if (!w.label) return false;
    const l: string = w.label;
    // Bio was sliced at 60 chars — detect by exact length OR bio keywords
    if (l.length === 60) return true;
    if (BIO_KEYWORDS.some(kw => l.toLowerCase().includes(kw.toLowerCase()))) return true;
    // Also catch "Wallet {8chars} is a..." pattern
    if (/^Wallet [1-9A-HJ-NP-Za-km-z]{8} /.test(l)) return true;
    return false;
  });

  let fixed = 0;
  for (const w of corrupted) {
    const newLabel = w.rank ? `Rank #${w.rank} Wallet` : `Wallet ${w.address.slice(0, 8)}`;
    await sb.from("wallets").update({ label: newLabel }).eq("address", w.address);
    fixed++;
  }

  return NextResponse.json({
    scanned: wallets.length,
    corrupted: corrupted.length,
    fixed,
    examples: corrupted.slice(0, 5).map((w: any) => ({ address: w.address.slice(0, 8), old: w.label }))
  });
}
