import { publicClient } from "@/lib/db";
import { walletPortfolio, walletTradeHistory, WalletTrade } from "@/lib/birdeye";
import { WalletScorecard } from "@/components/WalletScorecard";
import { WalletTier, tierFromRank } from "@/components/WalletTier";
import Link from "next/link";

export const revalidate = 60;

async function getWallet(address: string) {
  const sb = publicClient();
  if (!sb) return null;
  const { data } = await sb.from("wallets").select("*").eq("address", address).single();
  return data;
}

async function getWalletSignals(address: string) {
  const sb = publicClient();
  if (!sb) return [];
  const { data } = await sb
    .from("signals")
    .select("id, token_symbol, token_address, score, pnl_pct, peak_pct, pnl_24h_pct, detected_at, buyers, buyer_count")
    .contains("buyers", [address])
    .order("detected_at", { ascending: false })
    .limit(50);
  return (data || []).map((s: any) => ({
    id: s.id,
    token_symbol: s.token_symbol,
    token_address: s.token_address,
    score: s.score,
    pnl_pct: s.pnl_pct,
    peak_pct: s.peak_pct,
    pnl_24h_pct: s.pnl_24h_pct,
    detected_at: s.detected_at,
    buyer_count: s.buyer_count
  }));
}

async function getRecentTrades(address: string) {
  const sb = publicClient();
  if (!sb) return [];
  const { data } = await sb
    .from("trades")
    .select("*")
    .eq("wallet", address)
    .order("block_time", { ascending: false })
    .limit(100);
  return data || [];
}

async function getPortfolio(address: string) {
  try { return await walletPortfolio(address); }
  catch { return null; }
}

async function getBirdeyeTrades(address: string): Promise<{ items: WalletTrade[]; source: "birdeye" }> {
  try {
    const result = await walletTradeHistory(address, { limit: 50 });
    return { items: result.items || [], source: "birdeye" };
  } catch {
    return { items: [], source: "birdeye" };
  }
}

async function getWalletBio(address: string, trades: any[]): Promise<string | null> {
  if (trades.length < 5) return null;

  const buys = trades.filter((t: any) => t.side === "buy");
  const sells = trades.filter((t: any) => t.side === "sell");
  const totalVol = trades.reduce((s: number, t: any) => s + (t.volume_usd || 0), 0);
  const symbols = Array.from(new Set(trades.map((t: any) => t.token_symbol).filter(Boolean))).slice(0, 10) as string[];
  const span = trades.length > 1
    ? (new Date(trades[0].block_time).getTime() - new Date(trades[trades.length - 1].block_time).getTime()) / (24 * 3600 * 1000)
    : 0;

  const holds: number[] = [];
  for (const sell of sells) {
    const sellTime = new Date(sell.block_time).getTime();
    const matchingBuy = buys.find(
      (b: any) => b.token_symbol === sell.token_symbol && new Date(b.block_time).getTime() < sellTime
    );
    if (matchingBuy) holds.push((sellTime - new Date(matchingBuy.block_time).getTime()) / 3600000);
  }
  const medianHold = holds.length ? holds.sort((a, b) => a - b)[Math.floor(holds.length / 2)] : null;

  const summary = `Wallet ${address.slice(0, 8)}…
- ${trades.length} trades over ${span.toFixed(1)} days
- ${buys.length} buys / ${sells.length} sells
- total volume: $${Math.round(totalVol).toLocaleString()}
- typical tokens: ${symbols.join(", ")}
- median hold (closed positions): ${medianHold ? `${medianHold.toFixed(1)}h` : "n/a"}`;

  const SYS = `You are an on-chain analyst. Given a Solana wallet's recent trade pattern, write a 2-sentence "biography" describing their style: specialty (memecoins / pump.fun / liquidity provision / arbitrage / etc.), typical hold period, bias (early-stage, late-stage, contrarian, etc.). Be concrete with numbers. No hedging. No emoji.`;

  if (process.env.GROQ_API_KEY) {
    try {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.GROQ_API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "llama-3.3-70b-versatile", max_tokens: 160, temperature: 0.3,
          messages: [{ role: "system", content: SYS }, { role: "user", content: summary }]
        })
      });
      const j = (await res.json()) as { choices?: Array<{ message: { content: string } }> };
      const text = j.choices?.[0]?.message?.content?.trim();
      if (text) return text;
    } catch {}
  }

  // Rule-based fallback
  const ratio = buys.length / Math.max(1, sells.length);
  const stance = ratio > 1.3 ? "accumulator" : ratio < 0.7 ? "distributor" : "balanced trader";
  const speed = medianHold == null ? "varied hold patterns"
    : medianHold < 1 ? "scalper (sub-1h holds)"
    : medianHold < 6 ? "intraday trader"
    : medianHold < 48 ? "swing trader"
    : "position holder";
  return `${stance} with ${speed}. Recent focus: ${symbols.slice(0, 5).join(", ")}.`;
}

// ─── page ─────────────────────────────────────────────────────────────────────

async function getTrackedWalletCount(): Promise<number> {
  const sb = publicClient();
  if (!sb) return 0;
  const { count } = await sb.from("wallets").select("address", { count: "exact", head: true });
  return count ?? 0;
}

export default async function WalletPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  const [wallet, dbTrades, walletSignals, trackedWalletCount] = await Promise.all([
    getWallet(address),
    getRecentTrades(address),
    getWalletSignals(address),
    getTrackedWalletCount()
  ]);

  // If no DB trades (untracked wallet), fall back to Birdeye live data
  let trades: any[] = dbTrades;
  let tradesSource: "db" | "birdeye" = "db";
  if (dbTrades.length === 0) {
    const birdeyeResult = await getBirdeyeTrades(address);
    if (birdeyeResult.items.length > 0) {
      tradesSource = "birdeye";
      // Normalize Birdeye trade shape to match DB shape
      trades = birdeyeResult.items.map((t) => ({
        id: t.txHash,
        wallet: address,
        token_address: t.tokenAddress,
        token_symbol: t.tokenSymbol || t.tokenAddress.slice(0, 6),
        side: t.side,
        volume_usd: t.volumeUsd,
        price_usd: t.priceUsd,
        block_time: new Date(t.blockUnixTime * 1000).toISOString()
      }));
    }
  }

  // Portfolio: try Birdeye, fall back to inferring from trades
  const portfolio = await getPortfolio(address);

  // Infer top holdings from trades when portfolio API unavailable
  // Group buys by token, subtract sells → estimated net positions
  type InferredHolding = { token_address: string; token_symbol: string; buyVol: number; sellVol: number; netVol: number; buyCount: number; sellCount: number };
  let inferredHoldings: InferredHolding[] = [];
  if (!portfolio) {
    const holdingMap = new Map<string, InferredHolding>();
    for (const t of trades) {
      const addr = t.token_address;
      if (!addr) continue;
      const existing = holdingMap.get(addr) || { token_address: addr, token_symbol: t.token_symbol || addr.slice(0, 6), buyVol: 0, sellVol: 0, netVol: 0, buyCount: 0, sellCount: 0 };
      if (t.side === "buy") { existing.buyVol += t.volume_usd || 0; existing.buyCount++; }
      else { existing.sellVol += t.volume_usd || 0; existing.sellCount++; }
      existing.netVol = existing.buyVol - existing.sellVol;
      holdingMap.set(addr, existing);
    }
    // Sort by net vol if available, else by buy count (when volumes are $0)
    const allVol = Array.from(holdingMap.values()).reduce((s, h) => s + h.buyVol, 0);
    inferredHoldings = Array.from(holdingMap.values())
      .filter(h => h.buyCount > h.sellCount || h.netVol > 0) // more buys than sells = likely still holding
      .sort((a, b) => allVol > 0 ? b.netVol - a.netVol : b.buyCount - a.buyCount)
      .slice(0, 12);
  }

  const bio = await getWalletBio(address, trades);

  // Trade stats
  const buys = trades.filter((t: any) => t.side === "buy");
  const sells = trades.filter((t: any) => t.side === "sell");
  const totalVol = trades.reduce((s: number, t: any) => s + (t.volume_usd || 0), 0);
  const avgTradeSize = trades.length ? totalVol / trades.length : 0;
  const uniqueTokens = new Set(trades.map((t: any) => t.token_address).filter(Boolean)).size;
  const last24h = trades.filter((t: any) => Date.now() - new Date(t.block_time).getTime() < 24 * 60 * 60 * 1000);

  const tier = tierFromRank(wallet?.rank);
  const tierColors: Record<string, string> = {
    S: "from-amber to-red", A: "from-accent to-accent2", B: "from-accent2/60 to-accent/60", C: "from-border to-border"
  };
  const gradientFrom = tier ? tierColors[tier] : "from-accent/30 to-accent2/30";

  // Detect bio-corrupted labels: bio was sliced at 60 chars, so detect by length=60, bio keywords, or "Wallet {addr} is..." pattern
  const BIO_KEYWORDS = ["specialist", "accumulator", "distributor", "scalper", "swing trader", "intraday trader", "position hold", "Recent focus:", "memecoins", "memecoin", "pump.fun"];
  const rawLabel = wallet?.label || null;
  const isBioLabel = rawLabel != null && (
    rawLabel.length === 60 ||
    BIO_KEYWORDS.some(kw => rawLabel.toLowerCase().includes(kw.toLowerCase())) ||
    /^Wallet [1-9A-HJ-NP-Za-km-z]{8} /.test(rawLabel)
  );
  const displayLabel = isBioLabel
    ? (wallet?.rank ? `Rank #${wallet.rank} Wallet` : `Wallet ${address.slice(0, 8)}`)
    : rawLabel || (wallet?.rank ? `Rank #${wallet.rank} Wallet` : `Wallet ${address.slice(0, 8)}`);
  // If label was corrupted, use it as the bio instead
  const effectiveBio = bio || (isBioLabel ? rawLabel : null);

  const isTracked = !!wallet;

  return (
    <div className="space-y-6">

      {/* ── Not tracked banner ── */}
      {!isTracked && (
        <div className="glass rounded-xl border border-amber/30 bg-amber/5 p-4 text-sm">
          <div className="font-semibold text-amber">Wallet not in our tracked list</div>
          <div className="mt-1 text-muted">
            We only have on-chain data for {trackedWalletCount > 0 ? trackedWalletCount.toLocaleString() : "hundreds of"} top-PnL wallets we actively follow. This address isn&apos;t one of them, so trades, signals, and stats won&apos;t appear here.
            To get this wallet added, drop a message in{" "}
            <a href="https://t.me/Smart_MoneySol" className="text-accent hover:underline" target="_blank">the community</a>.
          </div>
        </div>
      )}

      {/* ── Hero ── */}
      <section className="glass relative overflow-hidden rounded-2xl p-6 md:p-8">
        <div
          className="pointer-events-none absolute inset-0 opacity-40"
          style={{ background: "radial-gradient(700px 350px at 80% -20%, rgba(124,92,255,0.2), transparent), radial-gradient(500px 250px at 10% 100%, rgba(34,211,238,0.12), transparent)" }}
        />
        <div className="relative flex flex-col gap-6 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0 flex-1">
            {/* Name + tier */}
            <div className="flex items-center gap-3">
              {/* Avatar from address */}
              <div
                className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${gradientFrom} text-base font-bold text-white`}
              >
                {displayLabel.slice(0, 2).toUpperCase()}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-xl font-bold md:text-2xl">{displayLabel}</h1>
                  {tier && <WalletTier rank={wallet?.rank} size="md" />}
                </div>
                <button
                  className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] text-muted hover:text-text transition-colors"
                  onClick={undefined}
                  title={address}
                >
                  {address.slice(0, 12)}…{address.slice(-6)}
                </button>
              </div>
            </div>

            {/* Bio */}
            {effectiveBio && (
              <div className="mt-4 rounded-xl border border-accent2/20 bg-accent2/5 p-3.5 text-sm leading-relaxed text-text">
                <span className="mr-2 rounded bg-accent2/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-accent2">AI Profile</span>
                {effectiveBio}
              </div>
            )}

            {/* External links */}
            <div className="mt-4 flex flex-wrap gap-2 text-xs">
              <a href={`https://birdeye.so/profile/${address}?chain=solana`} target="_blank" className="flex items-center gap-1 rounded-md border border-border bg-panel/60 px-3 py-1.5 text-muted hover:border-accent hover:text-text transition-colors">
                🦅 Birdeye
              </a>
              <a href={`https://solscan.io/account/${address}`} target="_blank" className="flex items-center gap-1 rounded-md border border-border bg-panel/60 px-3 py-1.5 text-muted hover:border-accent hover:text-text transition-colors">
                🔎 Solscan
              </a>
              <a href={`https://gmgn.ai/sol/address/${address}`} target="_blank" className="flex items-center gap-1 rounded-md border border-border bg-panel/60 px-3 py-1.5 text-muted hover:border-accent hover:text-text transition-colors">
                ⚡ GMGN
              </a>
              <a href={`https://dexscreener.com/solana?wallet=${address}`} target="_blank" className="flex items-center gap-1 rounded-md border border-border bg-panel/60 px-3 py-1.5 text-muted hover:border-accent hover:text-text transition-colors">
                📈 Dexscreener
              </a>
            </div>
          </div>

          {/* Right: rank + core stats */}
          <div className="flex flex-row gap-3 md:flex-col md:items-end md:gap-2">
            {wallet?.rank && (
              <div className="rounded-xl border border-border bg-panel2/80 px-4 py-2 text-center">
                <div className="font-mono text-3xl font-bold text-accent">#{wallet.rank}</div>
                <div className="text-[10px] uppercase tracking-wider text-muted">PnL rank</div>
              </div>
            )}
          </div>
        </div>

        {/* Stats grid */}
        <div className="relative mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat
            label="30d PnL"
            value={wallet?.pnl_30d_usd != null
              ? `${wallet.pnl_30d_usd > 0 ? "+" : ""}$${Math.abs(Math.round(wallet.pnl_30d_usd)).toLocaleString()}`
              : "—"}
            color={wallet?.pnl_30d_usd > 0 ? "text-green" : wallet?.pnl_30d_usd < 0 ? "text-red" : undefined}
          />
          <Stat
            label="Win rate"
            value={wallet?.win_rate != null ? `${Math.round(wallet.win_rate * 100)}%` : "—"}
            color={wallet?.win_rate >= 0.5 ? "text-green" : wallet?.win_rate ? "text-amber" : undefined}
          />
          <Stat label="Trades (30d)" value={wallet?.trades_30d ? wallet.trades_30d.toString() : trades.length.toString()} />
          <Stat
            label="Portfolio"
            value={portfolio ? `$${Math.round(portfolio.totalUsd || 0).toLocaleString()}` : "—"}
          />
        </div>
      </section>

      {/* ── Activity summary ── */}
      {trades.length > 0 && (
        <div className="glass rounded-2xl p-5">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-muted">Activity (tracked window)</h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <MiniStat label="Total trades" value={trades.length.toString()} />
            <MiniStat label="Buys / Sells" value={`${buys.length} / ${sells.length}`} />
            <MiniStat label="Unique tokens" value={uniqueTokens.toString()} />
            <MiniStat label="Avg trade size" value={`$${Math.round(avgTradeSize).toLocaleString()}`} />
            <MiniStat label="Total volume" value={`$${Math.round(totalVol).toLocaleString()}`} />
            <MiniStat label="Active last 24h" value={last24h.length > 0 ? `${last24h.length} trades` : "quiet"} />
            <MiniStat label="Signals fired" value={walletSignals.length.toString()} />
            <MiniStat label="Last trade" value={trades[0] ? timeAgo(trades[0].block_time) : "—"} />
          </div>
        </div>
      )}

      {/* ── Signal track record ── */}
      <WalletScorecard signals={walletSignals} address={address} />

      {/* ── Trades + Holdings ── */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="glass rounded-2xl p-6">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg font-semibold">Recent trades</h2>
            {tradesSource === "birdeye" && (
              <span className="rounded-full border border-accent2/30 bg-accent2/10 px-2 py-0.5 text-[10px] font-medium text-accent2">
                🦅 Live · Birdeye
              </span>
            )}
          </div>
          {trades.length === 0 ? (
            <div className="rounded-lg border border-border bg-panel2/50 p-6 text-center text-sm text-muted">
              No trades synced yet for this wallet.
            </div>
          ) : (
            <>
              <ul className="space-y-1.5 text-sm">
                {trades.filter((t: any) => (t.volume_usd || 0) > 0).slice(0, 20).map((t: any) => (
                  <li key={t.id} className="flex items-center justify-between rounded-lg px-2 py-1.5 hover:bg-panel2/60">
                    <Link href={`/token/${t.token_address}`} className="flex items-center gap-2 hover:text-accent min-w-0">
                      <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${t.side === "buy" ? "bg-green/15 text-green" : "bg-red/15 text-red"}`}>
                        {t.side.toUpperCase()}
                      </span>
                      <span className="font-medium truncate">{t.token_symbol || t.token_address?.slice(0, 8)}</span>
                    </Link>
                    <div className="shrink-0 text-right text-xs ml-2">
                      <div className="font-mono font-semibold">${Math.round(t.volume_usd || 0).toLocaleString()}</div>
                      <div className="text-muted">{timeAgo(t.block_time)}</div>
                    </div>
                  </li>
                ))}
              </ul>
              {trades.filter((t: any) => (t.volume_usd || 0) > 0).length > 20 && (
                <div className="mt-2 text-center text-xs text-muted">+ {trades.filter((t: any) => (t.volume_usd || 0) > 0).length - 20} more trades</div>
              )}
            </>
          )}
        </div>

        <div className="glass rounded-2xl p-6">
          {portfolio && portfolio.items?.length > 0 ? (
            <>
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-lg font-semibold">Top holdings</h2>
                <span className="text-xs text-muted">Total: <span className="font-mono font-semibold text-text">${Math.round(portfolio.totalUsd || 0).toLocaleString()}</span></span>
              </div>
              <ul className="space-y-2 text-sm">
                {portfolio.items
                  .sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0))
                  .slice(0, 12)
                  .map((p, i) => {
                    const pct = portfolio.totalUsd > 0 ? ((p.valueUsd || 0) / portfolio.totalUsd) * 100 : 0;
                    return (
                      <li key={i}>
                        <Link href={`/token/${p.address}`} className="flex items-center justify-between hover:text-accent">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between">
                              <span className="font-medium">{p.symbol}</span>
                              <span className="ml-2 font-mono text-xs">${Math.round(p.valueUsd || 0).toLocaleString()}</span>
                            </div>
                            <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-border">
                              <div className="h-full rounded-full bg-accent/60" style={{ width: `${Math.min(100, pct)}%` }} />
                            </div>
                          </div>
                        </Link>
                      </li>
                    );
                  })}
              </ul>
            </>
          ) : inferredHoldings.length > 0 ? (
            <>
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-lg font-semibold">Likely holdings</h2>
                <span className="rounded-full border border-border bg-panel2 px-2 py-0.5 text-[10px] text-muted">estimated · buys minus sells</span>
              </div>
              <ul className="space-y-2 text-sm">
                {inferredHoldings.map((h, i) => {
                  const allVol = inferredHoldings.reduce((s, x) => s + Math.max(0, x.netVol), 0);
                  const maxCount = inferredHoldings[0].buyCount;
                  const pct = allVol > 0
                    ? (Math.max(0, h.netVol) / allVol) * 100
                    : (h.buyCount / maxCount) * 100;
                  const dupSym = inferredHoldings.filter(x => x.token_symbol === h.token_symbol).length > 1;
                  const valueStr = h.netVol > 0 ? `$${Math.round(h.netVol).toLocaleString()} net` : `${h.buyCount} buy${h.buyCount !== 1 ? "s" : ""}`;
                  return (
                    <li key={i}>
                      <Link href={`/token/${h.token_address}`} className="flex items-center justify-between hover:text-accent">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-medium">${h.token_symbol}</span>
                              {dupSym && <span className="font-mono text-[10px] text-muted">{h.token_address.slice(0,4)}…</span>}
                            </div>
                            <span className="shrink-0 font-mono text-xs text-muted">{valueStr}</span>
                          </div>
                          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-border">
                            <div className="h-full rounded-full bg-accent2/60" style={{ width: `${Math.min(100, pct)}%` }} />
                          </div>
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <>
              <h2 className="mb-3 text-lg font-semibold">Top holdings</h2>
              <div className="rounded-lg border border-border bg-panel2/50 p-6 text-center text-sm text-muted">
                No holding data available for this wallet.
              </div>
            </>
          )}
        </div>
      </div>

      {/* ── Share ── */}
      <div className="glass rounded-2xl p-4 text-center text-sm text-muted">
        <a
          href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(
            `Watching ${wallet?.label || address.slice(0, 8)} on Smart Money Signals — rank #${wallet?.rank || "?"}, ${walletSignals.length} signals fired.\n\n#Solana #SmartMoney`
          )}&url=${encodeURIComponent(`https://smart-money-sol.vercel.app/wallet/${address}`)}`}
          target="_blank"
          className="inline-flex items-center gap-2 rounded-md border border-border bg-panel px-4 py-2 hover:border-accent hover:text-text transition-colors"
        >
          Share this wallet on X →
        </a>
      </div>

    </div>
  );
}

// ─── helpers ──────────────────────────────────────────────────────────────────

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="rounded-lg border border-border bg-panel2/60 p-3">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`mt-1 font-mono text-xl font-bold ${color || "text-text"}`}>{value}</div>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border/60 bg-panel/40 px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className="mt-0.5 font-mono text-sm font-semibold text-text">{value}</div>
    </div>
  );
}
