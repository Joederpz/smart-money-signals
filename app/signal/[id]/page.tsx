import { publicClient } from "@/lib/db";
import { ohlcv, safeTokenOverview } from "@/lib/birdeye";
import { notFound } from "next/navigation";
import Link from "next/link";
import { SignalReplay } from "@/components/SignalReplay";
import { Commentary } from "@/components/Commentary";
import { TradeLinks, PrimaryBuyButton } from "@/components/TradeLinks";
import { ShareSignalButton } from "@/components/ShareSignalButton";
import { HolderChart } from "@/components/HolderChart";
import { LivePriceTracker } from "@/components/LivePriceTracker";
import { assessRisk, tierColor, tierLabel } from "@/lib/risk";
import { formatDistanceToNow } from "date-fns";

export const revalidate = 180;

async function getSignal(id: number) {
  const sb = publicClient();
  if (!sb) return null;
  const { data } = await sb.from("signals").select("*").eq("id", id).single();
  return data;
}

async function getBuyers(signal: any) {
  const sb = publicClient();
  if (!sb) return [];
  const { data } = await sb
    .from("wallets")
    .select("address, label, rank, pnl_30d_usd, win_rate")
    .in("address", signal.buyers || []);
  return (data || []).sort((a: any, b: any) => (a.rank || 9999) - (b.rank || 9999));
}

/**
 * Pull holder-count history for this token from past signals (we record
 * `meta.holderCount` on every persisted signal as of Phase 1). Plus a live
 * "now" point from the current Birdeye fetch, appended in the page render.
 */
async function getHolderHistory(
  address: string,
  currentSignalId: number,
  currentHolders?: number | null
) {
  const sb = publicClient();
  if (!sb) return [];

  // Source 1: prior signals on this token that captured meta.holderCount.
  const { data: sigData } = await sb
    .from("signals")
    .select("id, detected_at, meta")
    .eq("token_address", address)
    .order("detected_at", { ascending: true });

  // Source 2: holder_snapshots pool — oldest baseline we captured during seeding.
  const { data: snapData } = await sb
    .from("app_state")
    .select("value")
    .eq("key", "holder_snapshots")
    .maybeSingle();
  const snaps = (snapData?.value as Record<string, any>) || {};
  const snap = snaps[address];

  // Source 2b: holder_history — append-only log of holder counts per token.
  // Populated by /api/cron/refresh-pool. Provides multi-point chart history
  // without faking timestamps.
  const { data: histData } = await sb
    .from("app_state")
    .select("value")
    .eq("key", "holder_history")
    .maybeSingle();
  const history = (histData?.value as Array<{ a: string; h: number; t: string }>) || [];
  const historyForToken = history.filter((e) => e.a === address);

  const points: Array<{ t: number; holders: number; isThis: boolean; isNow?: boolean }> = [];

  if (snap && typeof snap.holders === "number" && snap.ts) {
    points.push({ t: new Date(snap.ts).getTime(), holders: snap.holders, isThis: false });
  }

  for (const e of historyForToken) {
    points.push({ t: new Date(e.t).getTime(), holders: e.h, isThis: false });
  }

  for (const s of (sigData || []) as any[]) {
    if (typeof s.meta?.holderCount === "number") {
      points.push({
        t: new Date(s.detected_at).getTime(),
        holders: s.meta.holderCount,
        isThis: s.id === currentSignalId
      });
    }
  }

  // Source 3: live "now" point from current Birdeye holder count. Always
  // useful so old signals (pre-holder-tracking) still get at least one
  // visible data point. Includes downward movement — holder bleed IS signal.
  if (typeof currentHolders === "number" && currentHolders > 0) {
    points.push({ t: Date.now(), holders: currentHolders, isThis: false, isNow: true });
  }

  // Sort and dedupe within ±60s windows to avoid stacked duplicate dots.
  points.sort((a, b) => a.t - b.t);
  const deduped: typeof points = [];
  for (const p of points) {
    const last = deduped[deduped.length - 1];
    if (last && Math.abs(p.t - last.t) < 60_000 && last.holders === p.holders) continue;
    deduped.push(p);
  }
  return deduped;
}

async function getTokenSecurity(address: string): Promise<any> {
  const apiKey = process.env.BIRDEYE_API_KEY;
  if (!apiKey) return null;
  try {
    const res = await fetch(
      `https://public-api.birdeye.so/defi/token_security?address=${address}`,
      { headers: { "x-api-key": apiKey, "x-chain": "solana" }, next: { revalidate: 300 } }
    );
    if (!res.ok) return null;
    const json = await res.json();
    return json?.data || null;
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const sb = publicClient();
  if (!sb) return {};
  const { data: s } = await sb
    .from("signals")
    .select("token_symbol, score, buyer_count, pnl_pct, pnl_1h_pct, pnl_6h_pct, pnl_24h_pct")
    .eq("id", parseInt(id))
    .single();
  if (!s) return {};
  const sym = s.token_symbol || "TOKEN";
  // Use best available PnL for meta
  const pnlVal = s.pnl_24h_pct ?? s.pnl_6h_pct ?? s.pnl_1h_pct ?? s.pnl_pct;
  const pnl = pnlVal != null ? ` · ${pnlVal > 0 ? "+" : ""}${pnlVal.toFixed(1)}%` : "";
  const title = `$${sym} — Smart Money Signal · score ${Math.round(s.score)}${pnl}`;
  const desc = `${s.buyer_count} top-PnL Solana wallets bought $${sym}. See the full backtest.`;
  return {
    title,
    description: desc,
    openGraph: { title, description: desc, images: [`/api/og/signal/${id}`] },
    twitter: { card: "summary_large_image", title, description: desc, images: [`/api/og/signal/${id}`] }
  };
}

function fmtPnl(v: number | null | undefined) {
  if (v == null) return null;
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
}

export default async function SignalReplayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const signal = await getSignal(parseInt(id));
  if (!signal) notFound();

  // Fetch meta first so we can pass live holder count to getHolderHistory
  // (lets the chart show a "now" point even for old signals without history).
  const meta = await safeTokenOverview(signal.token_address).catch(() => null);
  const sb = publicClient();
  const [buyers, security, holderHistory, firstStealth] = await Promise.all([
    getBuyers(signal),
    getTokenSecurity(signal.token_address),
    getHolderHistory(signal.token_address, signal.id, meta?.holder),
    // Identify the first-ever stealth signal so we can render a celebration
    // banner on its page (the contest-narrative-defining moment).
    sb
      ? sb
          .from("signals")
          .select("id, detected_at")
          .eq("kind", "stealth")
          .order("detected_at", { ascending: true })
          .limit(1)
          .then((r) => r.data?.[0] || null)
      : null
  ]);
  const isFirstStealth =
    signal.kind === "stealth" && firstStealth && (firstStealth as any).id === signal.id;

  // OHLCV chart data
  const signalTime = new Date(signal.detected_at).getTime();
  let candles: { unixTime: number; o: number; h: number; l: number; c: number; v: number }[] = [];
  try {
    const o = await ohlcv(signal.token_address, "15m", 192);
    candles = o.items || [];
  } catch {}

  const sym = signal.token_symbol || signal.token_address.slice(0, 6);
  const risk = assessRisk({
    liquidity: signal.meta?.liquidity,
    topHolderPct: signal.meta?.topHolderPct,
    v24hUSD: signal.meta?.v24hUSD,
    marketCap: signal.meta?.marketCap
  });

  // Prefer DB snapshots, fall back to OHLCV interpolation
  function ohlcvPnl(deltaMs: number): number | null {
    const target = signalTime + deltaMs;
    if (!candles.length || !signal.price_at_signal) return null;
    const c = candles.find((c) => c.unixTime * 1000 >= target);
    if (!c) return null;
    return ((c.c - signal.price_at_signal) / signal.price_at_signal) * 100;
  }

  const H1 = 60 * 60 * 1000;
  const pnls = {
    "1h": signal.pnl_1h_pct ?? ohlcvPnl(H1),
    "6h": signal.pnl_6h_pct ?? ohlcvPnl(6 * H1),
    "24h": signal.pnl_24h_pct ?? ohlcvPnl(24 * H1),
    now: signal.pnl_pct
  };

  // Has each interval snapshot been taken yet?
  const ageMs = Date.now() - signalTime;
  const has1h = ageMs >= H1;
  const has6h = ageMs >= 6 * H1;
  const has24h = ageMs >= 24 * H1;

  return (
    <div className="space-y-6">
      {/* First-ever stealth fire celebration. Renders only on the canonical
          first-stealth signal page — contest-defining historical moment. */}
      {isFirstStealth && (
        <div
          className="glass relative overflow-hidden rounded-2xl border-2 border-cyan-400/40 p-6"
          style={{
            background:
              "radial-gradient(900px 300px at 100% 0%, rgba(34,211,238,0.18), transparent), radial-gradient(700px 250px at 0% 100%, rgba(124,92,255,0.15), transparent)"
          }}
        >
          <div className="relative">
            <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-cyan-300">
              <span className="text-base">🦅</span>
              <span>First ever stealth accumulation signal</span>
            </div>
            <p className="text-sm leading-relaxed text-text">
              This is signal{" "}
              <Link href={`/signal/${signal.id}`} className="font-semibold text-cyan-300">
                #{signal.id}
              </Link>{" "}
              — the first stealth fire from this product, captured{" "}
              {formatDistanceToNow(new Date(signal.detected_at))} after we shipped the detector
              on top of @birdeye_data&apos;s Token Holder Chart API. Holders accumulating quietly,
              no cluster yet, price flat. The pattern price charts can&apos;t show.
            </p>
            <p className="mt-2 text-xs text-muted">
              Built for Birdeye Build-In-Public Sprint 3 · 24-hour turnaround from API release.
            </p>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="glass rounded-2xl p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <Link href={`/token/${signal.token_address}`} className="text-3xl font-bold hover:text-accent">
                ${sym}
              </Link>
              {signal.token_name && <span className="text-muted">{signal.token_name}</span>}
              <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${tierColor(risk.tier)} border-current/30`}>
                {tierLabel(risk.tier)}
              </span>
              {signal.kind === "sell" && (
                <span className="rounded-full bg-red/20 px-2 py-0.5 text-[10px] font-bold text-red">EXIT</span>
              )}
              {signal.kind === "stealth" && (
                <span className="rounded-full border border-cyan-400/40 bg-cyan-400/15 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                  🦅 STEALTH
                </span>
              )}
              {signal.kind === "graduation" && (
                <span className="rounded-full border border-purple-400/40 bg-purple-400/15 px-2 py-0.5 text-[10px] font-bold text-purple-300">
                  🎓 GRADUATED
                </span>
              )}
              {signal.kind === "bleed" && (
                <span className="rounded-full border border-red-400/40 bg-red-400/15 px-2 py-0.5 text-[10px] font-bold text-red-300">
                  🩸 BLEED
                </span>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-3 text-sm text-muted">
              <span>Signal fired {formatDistanceToNow(new Date(signal.detected_at))} ago</span>
              {signal.kind === "stealth" || signal.kind === "bleed" ? (
                <>
                  <span>·</span>
                  <span>
                    Holders {(signal.meta?.stealthOldHolders || 0).toLocaleString()} →{" "}
                    {(signal.meta?.stealthCurrentHolders || 0).toLocaleString()}
                  </span>
                  {signal.meta?.stealthGrowthPct != null && (
                    <>
                      <span>·</span>
                      <span className={signal.kind === "bleed" ? "text-red-300" : "text-cyan-300"}>
                        {signal.meta.stealthGrowthPct >= 0 ? "+" : ""}
                        {signal.meta.stealthGrowthPct.toFixed(2)}%{" "}
                        {signal.kind === "bleed" ? "drop" : "growth"}
                      </span>
                    </>
                  )}
                </>
              ) : (
                <>
                  <span>·</span>
                  <span>{signal.buyer_count} smart wallets</span>
                  {signal.combined_volume_usd > 0 && (
                    <>
                      <span>·</span>
                      <span>${Math.round(signal.combined_volume_usd).toLocaleString()} volume</span>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
          <div className="flex flex-col items-end gap-3">
            <div className="text-right">
              <div className="font-mono text-4xl font-bold text-accent">{Math.round(signal.score)}</div>
              <div className="text-[10px] uppercase tracking-wider text-muted">score</div>
            </div>
            <div className="flex items-center gap-2">
              <ShareSignalButton
                id={signal.id}
                symbol={signal.token_symbol || signal.token_address.slice(0, 6)}
                score={signal.score}
                kind={signal.kind}
                growthPct={signal.meta?.stealthGrowthPct}
                oldHolders={signal.meta?.stealthOldHolders}
                newHolders={signal.meta?.stealthCurrentHolders}
                buyerCount={signal.buyer_count}
              />
              {signal.kind !== "sell" && signal.kind !== "bleed" && (
                <PrimaryBuyButton tokenAddress={signal.token_address} symbol={signal.token_symbol} />
              )}
            </div>
          </div>
        </div>

        {/* Live price tracker — shows current DexScreener price + return vs entry,
            polled every 30s. Especially valuable for stealth signals on pump.fun
            tokens where Birdeye doesn't index price (so peak_pct never lands). */}
        {(signal.kind === "stealth" || signal.kind === "buy" || signal.kind === "sell" || signal.kind === "bleed") && signal.token_address && (
          <div className="mt-4 border-t border-border pt-4">
            <LivePriceTracker
              address={signal.token_address}
              priceAtSignal={signal.price_at_signal}
              symbol={signal.token_symbol}
            />
          </div>
        )}

        {/* Token stats row */}
        {meta && (
          <div className="mt-4 grid grid-cols-2 gap-2 border-t border-border pt-4 text-sm md:grid-cols-3 lg:grid-cols-6">
            {meta.price != null && (
              <div>
                <div className="text-[10px] uppercase text-muted">Price now</div>
                <div className="font-mono font-semibold">${meta.price < 0.001 ? meta.price.toExponential(2) : meta.price.toFixed(6)}</div>
              </div>
            )}
            {signal.price_at_signal != null && (
              <div>
                <div className="text-[10px] uppercase text-muted">At signal</div>
                <div className="font-mono font-semibold text-muted">${signal.price_at_signal < 0.001 ? signal.price_at_signal.toExponential(2) : signal.price_at_signal.toFixed(6)}</div>
              </div>
            )}
            {meta.liquidity != null && (
              <div>
                <div className="text-[10px] uppercase text-muted">Liquidity</div>
                <div className="font-mono font-semibold">{meta.liquidity >= 1e6 ? `$${(meta.liquidity/1e6).toFixed(1)}M` : `$${(meta.liquidity / 1000).toFixed(0)}k`}</div>
              </div>
            )}
            {meta.marketCap != null && (
              <div>
                <div className="text-[10px] uppercase text-muted">Market cap</div>
                <div className="font-mono font-semibold">
                  {meta.marketCap >= 1e6 ? `$${(meta.marketCap / 1e6).toFixed(1)}M` : `$${(meta.marketCap / 1000).toFixed(0)}k`}
                </div>
              </div>
            )}
            {meta.v24hUSD != null && (
              <div>
                <div className="text-[10px] uppercase text-muted">24h volume</div>
                <div className="font-mono font-semibold">
                  {meta.v24hUSD >= 1e6 ? `$${(meta.v24hUSD / 1e6).toFixed(1)}M` : `$${(meta.v24hUSD / 1000).toFixed(0)}k`}
                </div>
              </div>
            )}
            {/* Holders — Birdeye holder count + delta since signal fired */}
            {(meta.holder != null || signal.meta?.holderCount != null) && (() => {
              const live = typeof meta.holder === "number" ? meta.holder : null;
              const atSig = typeof signal.meta?.holderCount === "number" ? signal.meta.holderCount : null;
              const sinceDelta = live != null && atSig != null ? live - atSig : null;
              const sincePct = sinceDelta != null && atSig ? (sinceDelta / atSig) * 100 : null;
              const fmt = (n: number) => n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `${n}`;
              const headline = live ?? atSig ?? 0;
              return (
                <div>
                  <div className="text-[10px] uppercase text-muted">Holders</div>
                  <div className="font-mono font-semibold">{fmt(headline)}</div>
                  {sinceDelta != null && sinceDelta !== 0 && (
                    <div className={`text-[10px] font-mono ${sinceDelta > 0 ? "text-emerald-400" : "text-red-400"}`}>
                      {sinceDelta > 0 ? "+" : ""}{fmt(Math.abs(sinceDelta))}
                      {sincePct != null ? ` (${sincePct >= 0 ? "+" : ""}${sincePct.toFixed(1)}%)` : ""} since signal
                    </div>
                  )}
                  {sinceDelta == null && typeof signal.meta?.holderDelta24h === "number" && signal.meta.holderDelta24h !== 0 && (
                    <div className={`text-[10px] font-mono ${signal.meta.holderDelta24h > 0 ? "text-emerald-400" : "text-red-400"}`}>
                      {signal.meta.holderDelta24h > 0 ? "+" : ""}{fmt(Math.abs(signal.meta.holderDelta24h))} pre-signal 24h
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}
      </div>

      {/* Performance receipts */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-1 text-lg font-semibold">Performance receipts</h2>
        <p className="mb-4 text-xs text-muted">
          Measured from signal price (${signal.price_at_signal != null ? signal.price_at_signal.toExponential(4) : "—"}).
          Peak = highest price reached after the signal — the best-achievable exit.
        </p>
        {/* Peak gets its own row, hero treatment — it's the most important number */}
        {signal.peak_pct != null && (
          <div className="mb-3">
            <PnlTile label="🏔 Peak return (best exit)" value={signal.peak_pct} highlight peak />
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <PnlTile label="1h after" value={pnls["1h"]} pending={!has1h} />
          <PnlTile label="6h after" value={pnls["6h"]} pending={!has6h} />
          <PnlTile label="24h after" value={pnls["24h"]} pending={!has24h} />
          <PnlTile label="Now" value={pnls.now} />
        </div>
      </div>

      {/* Chart */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-4 text-lg font-semibold">Price action</h2>
        <SignalReplay
          candles={candles}
          signalTime={signalTime}
          priceAtSignal={signal.price_at_signal}
          liquidity={meta?.liquidity ?? signal.meta?.liquidity ?? null}
          marketCap={meta?.marketCap ?? signal.meta?.marketCap ?? null}
        />
      </div>

      {/* Holder accumulation chart — built on Birdeye's holder data */}
      <div className="glass rounded-2xl p-6">
        <div className="mb-1 flex items-baseline justify-between gap-3">
          <h2 className="text-lg font-semibold">Holder accumulation</h2>
          <span className="text-[10px] uppercase tracking-wider text-muted">Built on Birdeye</span>
        </div>
        <p className="mb-4 text-xs text-muted">
          Holder count over time, captured at every signal we&apos;ve fired on this token.
          Price charts can&apos;t show accumulation. Holder retention does — this is the leading indicator.
        </p>
        <HolderChart
          data={[
            ...holderHistory,
            ...(meta?.holder != null && (!holderHistory.length || holderHistory[holderHistory.length - 1].holders !== meta.holder)
              ? [{ t: Date.now(), holders: meta.holder }]
              : [])
          ]}
          signalAt={signalTime}
        />
      </div>

      <Commentary signalId={signal.id} />

      {/* Security info */}
      {security && (
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Token security</h2>
          <SecurityPanel sec={security} topHolderPct={signal.meta?.topHolderPct} />
        </div>
      )}

      {/* Trade links */}
      <div className="glass rounded-2xl p-6">
        <div className="mb-3 text-xs uppercase tracking-wider text-muted">Trade ${sym}</div>
        <TradeLinks tokenAddress={signal.token_address} />
      </div>

      {/* Buyers */}
      <div className="glass rounded-2xl p-6">
        <h2 className="mb-4 text-lg font-semibold">Who bought ({buyers.length})</h2>
        <ul className="space-y-2 text-sm">
          {buyers.map((w: any) => (
            <li key={w.address} className="flex items-center justify-between border-b border-border/50 pb-2">
              <Link href={`/wallet/${w.address}`} className="hover:text-accent">
                <div className="font-medium">{w.label || "Wallet"}</div>
                <div className="font-mono text-[10px] text-muted">
                  {w.address.slice(0, 8)}…{w.address.slice(-6)}
                </div>
              </Link>
              <div className="text-right text-xs">
                <div className="font-mono font-semibold text-text">#{w.rank || "?"}</div>
                <div className="font-mono text-muted">{Math.round((w.win_rate || 0) * 100)}% win</div>
                <div className="font-mono text-muted text-[10px]">
                  ${Math.round(w.pnl_30d_usd || 0).toLocaleString()} 30d
                </div>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function PnlTile({
  label,
  value,
  highlight,
  pending,
  peak
}: {
  label: string;
  value: number | null | undefined;
  highlight?: boolean;
  pending?: boolean;
  peak?: boolean;
}) {
  const v = value ?? null;
  const color = v == null ? "text-muted" : v > 0 ? "text-green" : v < 0 ? "text-red" : "text-muted";
  const bgColor = v == null ? "" : v > 10 ? "bg-green/10" : v > 0 ? "bg-green/5" : v < -10 ? "bg-red/10" : v < 0 ? "bg-red/5" : "";
  const barWidth = v == null ? 0 : Math.min(100, Math.abs(v) * 2);
  const barColor = v != null && v > 0 ? "bg-green" : "bg-red";

  // Peak tile gets enhanced treatment — bigger, gradient border
  if (peak) {
    return (
      <div className="rounded-xl border border-green/40 bg-gradient-to-r from-green/10 via-accent2/5 to-transparent p-5">
        <div className="flex items-baseline justify-between gap-3">
          <div>
            <div className="text-xs uppercase tracking-wider text-muted">{label}</div>
            <div className={`mt-1 font-mono text-3xl font-bold ${color}`}>
              {v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`}
            </div>
          </div>
          {v != null && v > 0 && (
            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wider text-muted">if you exited at peak</div>
              <div className="font-mono text-sm text-muted">$1 → ${(1 + v / 100).toFixed(2)}</div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`rounded-lg border ${highlight ? "border-accent/40" : "border-border"} ${bgColor} bg-panel2 p-3 overflow-hidden relative`}>
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`mt-1 font-mono text-xl font-bold ${color}`}>
        {pending && v == null ? (
          <span className="text-sm text-muted italic">pending…</span>
        ) : v == null ? (
          "—"
        ) : (
          `${v > 0 ? "+" : ""}${v.toFixed(1)}%`
        )}
      </div>
      {v != null && (
        <div className="mt-1.5 h-1 w-full rounded-full bg-border/50">
          <div
            className={`h-1 rounded-full ${barColor} transition-all`}
            style={{ width: `${barWidth}%` }}
          />
        </div>
      )}
    </div>
  );
}

function SecurityPanel({ sec, topHolderPct }: { sec: any; topHolderPct?: number | null }) {
  const checks = [
    { label: "Mint authority", ok: !sec.mintAuthority, value: sec.mintAuthority ? "⚠ Active" : "✓ Disabled" },
    { label: "Freeze authority", ok: !sec.freezeAuthority, value: sec.freezeAuthority ? "⚠ Active" : "✓ Disabled" },
    { label: "Mutable metadata", ok: !sec.mutableMetadata, value: sec.mutableMetadata ? "⚠ Mutable" : "✓ Immutable" },
    {
      label: "Top 10 holders",
      ok: topHolderPct == null || topHolderPct < 80,
      value: topHolderPct != null ? `${topHolderPct.toFixed(0)}%` : "—"
    }
  ];

  const risks = checks.filter((c) => !c.ok);

  return (
    <div className="space-y-2">
      {risks.length === 0 && (
        <div className="rounded-lg bg-green/10 px-4 py-2 text-sm text-green">No major security risks detected</div>
      )}
      {risks.length > 0 && (
        <div className="rounded-lg bg-red/10 px-4 py-2 text-sm text-red">{risks.length} risk flag(s) detected</div>
      )}
      <div className="grid grid-cols-2 gap-2 pt-2 md:grid-cols-4">
        {checks.map((c) => (
          <div key={c.label} className={`rounded-lg border p-3 ${c.ok ? "border-green/30 bg-green/5" : "border-red/30 bg-red/5"}`}>
            <div className="text-[10px] uppercase tracking-wider text-muted">{c.label}</div>
            <div className={`mt-1 text-sm font-semibold ${c.ok ? "text-green" : "text-red"}`}>{c.value}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
