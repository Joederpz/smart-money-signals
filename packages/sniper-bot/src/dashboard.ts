/**
 * A small read-only web dashboard, served by the bot itself (DASHBOARD=true),
 * for watching it from a phone or another computer.
 *
 * - Read only: there is no endpoint that buys, sells, changes a setting or
 *   shows a key. It only serves a page, its script and its stylesheet, and a
 *   JSON summary built from a whitelist of fields.
 * - Password: every request needs HTTP Basic auth with DASHBOARD_PASSWORD
 *   (any user name). Ten wrong tries from one address lock it out for ten
 *   minutes.
 * - Listens on DASHBOARD_HOST (127.0.0.1 by default, so only this computer
 *   can open it until you choose otherwise).
 * - No dependencies: Node's own http server and a page that draws itself.
 */
import http from "http";
import { createHash, timingSafeEqual } from "crypto";

// ─── data ────────────────────────────────────────────────────────────────────

export type DashPosition = {
  symbol: string;
  address: string;
  strategy: string;
  stakeUsd: number;
  entryPrice: number;
  lastPrice: number | null;
  pnlPct: number | null;
  peakPct: number;
  soldPct: number;
  ageMin: number;
  slPct: number;
  trailPct: number | null;
};

export type DashLive = {
  mode: "sim" | "live";
  strategy: string;
  feed: string;
  feedOk: boolean | null;
  startedAt: number;
  lastTickAt: number | null;
  stakeUsd: number;
  maxOpen: number;
  dailyLossLimitUsd: number;
  todayUsd: Record<string, number>;
  positions: DashPosition[];
  features: string[];
};

type StratTally = { trades: number; wins: number; realizedUsd: number };

export type DashEvent = {
  at: string;
  event: string;
  strategy?: string;
  symbol?: string;
  address?: string;
  reason?: string;
  realizedUsd?: number;
  pnlPct?: number;
  stakeUsd?: number;
  score?: number;
};

const SHOWN_EVENTS = new Set(["open", "close", "partial", "buy_failed", "sell_failed", "partial_failed"]);
const isSkip = (e: string) => e.startsWith("skipped");

/** Running totals from trades.jsonl: per-strategy results, an equity curve, recent activity and skip counts. */
export class AuditStats {
  perStrategy: Record<string, StratTally> = {};
  equity: Array<{ t: number; usd: number }> = [];
  recent: DashEvent[] = [];
  skips: Record<string, number> = {};
  private cum = 0;

  constructor(text = "", private keep = 40, private maxPoints = 500) {
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        this.add(JSON.parse(line));
      } catch {
        // skip unreadable lines
      }
    }
  }

  add(ev: Record<string, unknown>): void {
    const name = String(ev.event ?? "");
    const strategy = typeof ev.strategy === "string" ? ev.strategy : undefined;
    const at = typeof ev.at === "string" ? ev.at : new Date().toISOString();
    if (isSkip(name)) this.skips[name] = (this.skips[name] ?? 0) + 1;
    if (name === "close" && strategy && typeof ev.realized_usd === "number") {
      const s = (this.perStrategy[strategy] ??= { trades: 0, wins: 0, realizedUsd: 0 });
      s.trades++;
      if (ev.realized_usd > 0) s.wins++;
      s.realizedUsd += ev.realized_usd;
      this.cum += ev.realized_usd;
      this.equity.push({ t: Date.parse(at) || Date.now(), usd: Math.round(this.cum * 100) / 100 });
      if (this.equity.length > this.maxPoints * 2) {
        // keep the shape: every other point of the older half
        const half = this.equity.length - this.maxPoints;
        this.equity = [...this.equity.slice(0, half).filter((_, i) => i % 2 === 0), ...this.equity.slice(half)];
      }
    }
    if (SHOWN_EVENTS.has(name) || isSkip(name)) {
      const num = (k: string) => (typeof ev[k] === "number" && Number.isFinite(ev[k]) ? (ev[k] as number) : undefined);
      const str = (k: string) => (typeof ev[k] === "string" ? String(ev[k]).slice(0, 64) : undefined);
      this.recent.unshift({
        at,
        event: name,
        strategy,
        symbol: str("symbol"),
        address: str("address"),
        reason: str("reason"),
        realizedUsd: num("realized_usd") ?? num("leg_usd"),
        pnlPct: num("pnl_pct"),
        stakeUsd: num("stake_usd"),
        score: num("score")
      });
      if (this.recent.length > this.keep) this.recent.length = this.keep;
    }
  }
}

/** The JSON the page reads. Only whitelisted fields; never a key, a wallet address or a setting's secret. */
export function stateJson(live: DashLive, stats: AuditStats, now = Date.now()) {
  return {
    now,
    mode: live.mode,
    strategy: live.strategy,
    feed: live.feed,
    feedOk: live.feedOk,
    upSec: Math.round((now - live.startedAt) / 1000),
    lastTickSecAgo: live.lastTickAt == null ? null : Math.round((now - live.lastTickAt) / 1000),
    stakeUsd: live.stakeUsd,
    maxOpen: live.maxOpen,
    dailyLossLimitUsd: live.dailyLossLimitUsd,
    todayUsd: live.todayUsd,
    features: live.features,
    positions: live.positions,
    perStrategy: stats.perStrategy,
    equity: stats.equity,
    recent: stats.recent,
    skips: stats.skips
  };
}

// ─── auth ────────────────────────────────────────────────────────────────────

const digest = (s: string) => createHash("sha256").update(s).digest();

/** True when an Authorization header carries the password (any user name). */
export function checkBasicAuth(header: string | undefined, password: string): boolean {
  if (!header || !header.startsWith("Basic ")) return false;
  let decoded = "";
  try {
    decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
  } catch {
    return false;
  }
  const i = decoded.indexOf(":");
  if (i < 0) return false;
  return timingSafeEqual(digest(decoded.slice(i + 1)), digest(password));
}

// ─── server ──────────────────────────────────────────────────────────────────

export type DashboardOptions = {
  host: string;
  port: number;
  password: string;
  live: () => DashLive;
  stats: AuditStats;
  maxFailures?: number;
  lockMs?: number;
};

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
};

export function createDashboard(o: DashboardOptions): Promise<{ server: http.Server; url: string; close(): Promise<void> }> {
  const maxFailures = o.maxFailures ?? 10;
  const lockMs = o.lockMs ?? 10 * 60_000;
  const failures = new Map<string, { n: number; since: number }>();

  const server = http.createServer((req, res) => {
    const ip = req.socket.remoteAddress ?? "?";
    const f = failures.get(ip);
    if (f && Date.now() - f.since > lockMs) failures.delete(ip);
    const locked = (failures.get(ip)?.n ?? 0) >= maxFailures;
    if (locked) {
      res.writeHead(429, { ...SECURITY_HEADERS, "Content-Type": "text/plain" });
      res.end("Too many wrong passwords. Try again in a few minutes.");
      return;
    }
    if (!checkBasicAuth(req.headers.authorization, o.password)) {
      if (req.headers.authorization) {
        const cur = failures.get(ip) ?? { n: 0, since: Date.now() };
        cur.n++;
        failures.set(ip, cur);
        if (failures.size > 10_000) failures.clear();
      }
      res.writeHead(401, { ...SECURITY_HEADERS, "Content-Type": "text/plain", "WWW-Authenticate": 'Basic realm="sniper bot", charset="UTF-8"' });
      res.end("Password needed.");
      return;
    }
    failures.delete(ip);
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { ...SECURITY_HEADERS, Allow: "GET, HEAD", "Content-Type": "text/plain" });
      res.end("Read only.");
      return;
    }
    const url = (req.url ?? "/").split("?")[0];
    const send = (type: string, body: string) => {
      res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": type });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    try {
      if (url === "/") return send("text/html; charset=utf-8", PAGE);
      if (url === "/app.js") return send("text/javascript; charset=utf-8", SCRIPT);
      if (url === "/app.css") return send("text/css; charset=utf-8", STYLE);
      if (url === "/api/state") return send("application/json", JSON.stringify(stateJson(o.live(), o.stats)));
    } catch (e: any) {
      res.writeHead(500, { ...SECURITY_HEADERS, "Content-Type": "text/plain" });
      res.end("Dashboard error.");
      return;
    }
    res.writeHead(404, { ...SECURITY_HEADERS, "Content-Type": "text/plain" });
    res.end("Not found.");
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port, o.host, () => {
      server.off("error", reject);
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : o.port;
      const host = o.host === "0.0.0.0" || o.host === "::" ? "localhost" : o.host;
      resolve({
        server,
        url: `http://${host.includes(":") ? `[${host}]` : host}:${port}/`,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

// ─── page ────────────────────────────────────────────────────────────────────

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b0d12">
<meta name="robots" content="noindex">
<title>Sniper bot</title>
<link rel="stylesheet" href="/app.css">
</head>
<body>
<header>
  <div class="row">
    <h1>Sniper bot</h1>
    <span id="mode" class="badge">…</span>
  </div>
  <div id="status" class="muted">Loading…</div>
</header>
<main>
  <section class="cards" id="cards"></section>
  <section>
    <h2>Realized P&amp;L</h2>
    <div id="equity" class="chart"></div>
  </section>
  <section>
    <h2>Open positions <span id="opencount" class="muted"></span></h2>
    <div id="positions"></div>
  </section>
  <section>
    <h2>Recent activity</h2>
    <div id="recent"></div>
  </section>
  <section>
    <h2>Skipped signals</h2>
    <div id="skips" class="muted"></div>
  </section>
  <footer class="muted" id="foot">Read only. Refreshes every 5 seconds.</footer>
</main>
<script src="/app.js"></script>
</body>
</html>`;

const STYLE = `
:root{--bg:#0b0d12;--card:#141821;--line:#232a36;--text:#e8ecf3;--muted:#8a93a6;--green:#3ddc84;--red:#ff5c6c;--amber:#ffb84d;--blue:#5aa9ff}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
header{position:sticky;top:0;background:rgba(11,13,18,.95);backdrop-filter:blur(8px);padding:12px 16px;border-bottom:1px solid var(--line);z-index:1}
main{padding:12px 16px 32px;max-width:900px;margin:0 auto}
h1{font-size:18px;margin:0}
h2{font-size:14px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:22px 0 8px;font-weight:600}
.row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.muted{color:var(--muted);font-size:13px}
.badge{font-size:12px;font-weight:700;padding:3px 8px;border-radius:999px;background:var(--line)}
.badge.sim{background:#1d3a5f;color:#9cc9ff}
.badge.live{background:#5a1a22;color:#ffb3bb}
.cards{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
@media(min-width:640px){.cards{grid-template-columns:repeat(4,1fr)}}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px}
.card .k{color:var(--muted);font-size:12px}
.card .v{font-size:20px;font-weight:700;margin-top:2px}
.card .s{color:var(--muted);font-size:12px;margin-top:2px}
.pos{color:var(--green)}.neg{color:var(--red)}
.list{background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.item{padding:10px 12px;border-top:1px solid var(--line);display:flex;justify-content:space-between;gap:10px}
.item:first-child{border-top:0}
.item .l{min-width:0}
.item .t{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.item .r{text-align:right;white-space:nowrap}
.chart{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:8px;height:150px}
.chart svg{width:100%;height:100%}
.empty{padding:14px 12px;color:var(--muted)}
a{color:var(--blue);text-decoration:none}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:middle}
.ok{background:var(--green)}.bad{background:var(--red)}.unk{background:var(--amber)}
`;

const SCRIPT = `"use strict";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const usd = (v) => (v == null ? "–" : (v < 0 ? "-$" : "+$") + Math.abs(v).toFixed(2));
const pct = (v) => (v == null ? "–" : (v >= 0 ? "+" : "") + v.toFixed(1) + "%");
const cls = (v) => (v == null || v === 0 ? "" : v > 0 ? "pos" : "neg");
const dur = (s) => (s < 60 ? s + "s" : s < 3600 ? Math.floor(s / 60) + "m" : s < 86400 ? Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m" : Math.floor(s / 86400) + "d " + Math.floor((s % 86400) / 3600) + "h");
const ago = (iso) => dur(Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000))) + " ago";
const tokenLink = (sym, addr) => (addr && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr) ? '<a href="https://dexscreener.com/solana/' + addr + '" target="_blank" rel="noopener noreferrer">$' + esc(sym) + "</a>" : "$" + esc(sym));
const WORDS = { open: "Bought", close: "Sold", partial: "Took profit", buy_failed: "Buy failed", sell_failed: "Sell failed", partial_failed: "Partial sell failed" };
const SKIPS = { skipped_cap: "at the open-position cap", skipped_daily_loss: "daily loss limit", skipped_smart_sold: "smart wallets already sold", skipped_chase: "price already ran up", skipped_unsafe: "failed rug checks", skipped_flow: "sellers outweighed buyers", skipped_creator: "creator lost us money before", skipped_creator_cap: "already holding that creator's token" };
const REASONS = { tp: "take profit", sl: "stop-loss", trail: "trailing stop", timeout: "time limit", smart_exit: "smart wallets sold", breakeven: "back to entry", empty: "wallet empty" };

function card(k, v, s, c) {
  return '<div class="card"><div class="k">' + esc(k) + '</div><div class="v ' + (c || "") + '">' + v + "</div>" + (s ? '<div class="s">' + s + "</div>" : "") + "</div>";
}

function equityChart(points) {
  if (!points.length) return '<div class="empty">No closed trades yet.</div>';
  const pts = [{ t: points[0].t, usd: 0 }, ...points];
  const xs = pts.map((p, i) => i), ys = pts.map((p) => p.usd);
  const min = Math.min(0, ...ys), max = Math.max(0, ...ys), span = max - min || 1;
  const W = 300, H = 130, pad = 4;
  const X = (i) => pad + (i / Math.max(1, xs.length - 1)) * (W - 2 * pad);
  const Y = (v) => pad + (1 - (v - min) / span) * (H - 2 * pad);
  const d = pts.map((p, i) => (i ? "L" : "M") + X(i).toFixed(1) + " " + Y(p.usd).toFixed(1)).join(" ");
  const last = ys[ys.length - 1];
  const color = last >= 0 ? "var(--green)" : "var(--red)";
  return '<svg viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" role="img" aria-label="Realized profit over time, now ' + usd(last) + '">' +
    '<line x1="0" x2="' + W + '" y1="' + Y(0).toFixed(1) + '" y2="' + Y(0).toFixed(1) + '" stroke="var(--line)" stroke-dasharray="3 3"/>' +
    '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>';
}

function render(s) {
  const mode = $("mode");
  mode.textContent = s.mode === "live" ? "LIVE" : "SIM";
  mode.className = "badge " + s.mode;
  const feedDot = s.feedOk == null ? "unk" : s.feedOk ? "ok" : "bad";
  const tick = s.lastTickSecAgo == null ? "no tick yet" : "last check " + dur(s.lastTickSecAgo) + " ago";
  $("status").innerHTML = '<span class="dot ' + feedDot + '"></span>' + esc(s.feed) + " · up " + dur(s.upSec) + " · " + tick;

  const strategies = Object.keys(s.todayUsd).length ? Object.keys(s.todayUsd) : Object.keys(s.perStrategy);
  let cards = "";
  for (const k of strategies) {
    const t = s.perStrategy[k] || { trades: 0, wins: 0, realizedUsd: 0 };
    const today = s.todayUsd[k] ?? 0;
    const label = strategies.length > 1 ? " (" + k + ")" : "";
    cards += card("Today" + label, usd(today), s.dailyLossLimitUsd > 0 ? "stops at -$" + s.dailyLossLimitUsd.toFixed(0) : "", cls(today));
    cards += card("All time" + label, usd(t.realizedUsd), t.trades + " trades · " + (t.trades ? Math.round((100 * t.wins) / t.trades) : 0) + "% won", cls(t.realizedUsd));
  }
  const unreal = s.positions.reduce((a, p) => a + (p.pnlPct == null ? 0 : (p.stakeUsd * (1 - p.soldPct / 100) * p.pnlPct) / 100), 0);
  if (strategies.length <= 1) {
    cards += card("Open now", String(s.positions.length) + (s.maxOpen > 0 ? " / " + s.maxOpen : ""), "stake $" + s.stakeUsd);
    cards += card("Unrealized", usd(unreal), "on open positions", cls(unreal));
  }
  $("cards").innerHTML = cards;
  $("equity").innerHTML = equityChart(s.equity);

  $("opencount").textContent = s.positions.length ? "(" + s.positions.length + ")" : "";
  $("positions").innerHTML = s.positions.length
    ? '<div class="list">' + s.positions.map((p) =>
        '<div class="item"><div class="l"><div class="t">' + tokenLink(p.symbol, p.address) + (strategies.length > 1 ? ' <span class="muted">' + esc(p.strategy) + "</span>" : "") + "</div>" +
        '<div class="muted">$' + p.stakeUsd.toFixed(0) + (p.soldPct ? " · " + p.soldPct + "% sold" : "") + " · held " + dur(Math.round(p.ageMin * 60)) + " · stop -" + p.slPct + "%" + (p.trailPct ? " · trail " + p.trailPct + "%" : "") + "</div></div>" +
        '<div class="r"><div class="' + cls(p.pnlPct) + '">' + pct(p.pnlPct) + '</div><div class="muted">peak ' + pct(p.peakPct) + "</div></div></div>").join("") + "</div>"
    : '<div class="list"><div class="empty">Nothing open.</div></div>';

  const items = s.recent.slice(0, 25).map((e) => {
    const skip = e.event.startsWith("skipped");
    const what = skip ? "Skipped: " + (SKIPS[e.event] || e.event.replace("skipped_", "").replace(/_/g, " ")) : WORDS[e.event] || e.event;
    const detail = e.event === "close" ? (REASONS[e.reason] || e.reason || "") : e.event === "open" && e.stakeUsd ? "$" + e.stakeUsd.toFixed(0) + (e.score != null ? " · score " + Math.round(e.score) : "") : "";
    const right = e.realizedUsd != null && (e.event === "close" || e.event === "partial") ? '<div class="' + cls(e.realizedUsd) + '">' + usd(e.realizedUsd) + "</div>" : "";
    return '<div class="item"><div class="l"><div class="t">' + esc(what) + " " + tokenLink(e.symbol || "?", e.address) + '</div><div class="muted">' + esc(detail) + (detail ? " · " : "") + ago(e.at) + (strategies.length > 1 && e.strategy ? " · " + esc(e.strategy) : "") + "</div></div>" +
      '<div class="r">' + right + "</div></div>";
  });
  $("recent").innerHTML = '<div class="list">' + (items.length ? items.join("") : '<div class="empty">Nothing yet.</div>') + "</div>";

  const sk = Object.entries(s.skips).sort((a, b) => b[1] - a[1]);
  $("skips").innerHTML = sk.length ? sk.map(([k, n]) => esc(SKIPS[k] || k) + ": " + n).join(" · ") : "None yet.";
  $("foot").textContent = "Read only. Updated " + new Date(s.now).toLocaleTimeString() + ". " + (s.features.length ? "On: " + s.features.join(", ") + "." : "");
}

let failures = 0;
async function refresh() {
  try {
    const r = await fetch("/api/state", { cache: "no-store", credentials: "same-origin" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    render(await r.json());
    failures = 0;
  } catch (e) {
    failures++;
    if (failures > 1) $("status").innerHTML = '<span class="dot bad"></span>Can\\'t reach the bot (' + esc(e.message) + "). Retrying…";
  }
}
refresh();
setInterval(refresh, 5000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
`;
