/**
 * /integrations/discord — self-service Discord webhook hookup.
 *
 * User pastes their Discord webhook URL. We fire a verification message
 * (proves the URL is live), then upsert into discord_hooks so the
 * fan-out worker mirrors every signal into their channel.
 */
"use client";

import Link from "next/link";
import { useState } from "react";

export default function DiscordIntegrationPage() {
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "ok" | "error">("idle");
  const [message, setMessage] = useState<string>("");
  const [mode, setMode] = useState<"register" | "remove">("register");

  const looksValid =
    url.startsWith("https://discord.com/api/webhooks/") ||
    url.startsWith("https://discordapp.com/api/webhooks/");

  async function submit() {
    if (!looksValid) {
      setStatus("error");
      setMessage("That doesn't look like a Discord webhook URL.");
      return;
    }
    setStatus("loading");
    setMessage("");
    try {
      const r = await fetch("/api/integrations/discord", {
        method: mode === "register" ? "POST" : "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ webhook_url: url })
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        setStatus("error");
        setMessage(
          j?.detail
            ? `${j.error}: ${j.detail}`
            : j?.error
              ? `Failed: ${j.error}`
              : "Failed — Discord rejected the webhook."
        );
        return;
      }
      setStatus("ok");
      setMessage(
        mode === "register"
          ? "✓ Subscribed. Check your channel — a verification message has already arrived."
          : "✓ Webhook removed. Signals will no longer mirror to that channel."
      );
    } catch (e: any) {
      setStatus("error");
      setMessage(`Network error: ${String(e?.message || e)}`);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <Link href="/" className="text-xs text-muted hover:text-text">← back to dashboard</Link>
        <h1 className="mt-2 flex items-center gap-3 text-3xl font-bold">
          <span className="text-indigo-400">⌬</span> Discord webhook
        </h1>
        <p className="mt-1 text-sm text-muted">
          Mirror every new signal into a Discord channel of your choice. No bot install — just a webhook URL.
        </p>
      </div>

      {/* Step-by-step explainer */}
      <div className="rounded-xl border border-border bg-panel/40 p-5">
        <div className="text-xs font-bold uppercase tracking-widest text-muted">How it works</div>
        <ol className="mt-3 space-y-3 text-sm">
          <Step
            n={1}
            title="Create a webhook in your Discord server"
            body={
              <>
                Open <em>Server Settings → Integrations → Webhooks → New Webhook</em>. Pick the channel
                you want signals delivered to. Copy the webhook URL — it looks like{" "}
                <code className="rounded bg-panel px-1 text-[11px]">https://discord.com/api/webhooks/123…/abc…</code>.
              </>
            }
          />
          <Step
            n={2}
            title="Paste it below"
            body="We'll fire a verification message immediately so you know it's live."
          />
          <Step
            n={3}
            title="Done. Every signal mirrors in."
            body={
              <>
                Cluster, elite, stealth holders, holder bleed, graduation — all delivered as rich embeds with
                live PnL once enrichment lands. <Link href="/feed.xml" className="text-accent2 hover:underline">RSS feed</Link>{" "}
                and <Link href="/sdk" className="text-accent2 hover:underline">SDK</Link> available too.
              </>
            }
          />
        </ol>
      </div>

      {/* The form */}
      <div className="rounded-xl border border-border bg-panel p-5">
        <div className="mb-3 flex items-center gap-2">
          <button
            onClick={() => { setMode("register"); setStatus("idle"); setMessage(""); }}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              mode === "register"
                ? "bg-indigo-500/20 text-indigo-200"
                : "border border-border text-muted hover:text-text"
            }`}
          >
            Subscribe
          </button>
          <button
            onClick={() => { setMode("remove"); setStatus("idle"); setMessage(""); }}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              mode === "remove"
                ? "bg-red-500/20 text-red-200"
                : "border border-border text-muted hover:text-text"
            }`}
          >
            Remove
          </button>
        </div>
        <label className="mb-1 block text-xs font-medium text-muted">
          Webhook URL
        </label>
        <input
          type="url"
          spellCheck={false}
          autoComplete="off"
          placeholder="https://discord.com/api/webhooks/…"
          value={url}
          onChange={(e) => setUrl(e.target.value.trim())}
          className="w-full rounded-md border border-border bg-bg px-3 py-2 font-mono text-sm text-text outline-none focus:border-indigo-400/60"
        />
        <button
          onClick={submit}
          disabled={!looksValid || status === "loading"}
          className={`mt-3 w-full rounded-md px-4 py-2 text-sm font-semibold transition ${
            !looksValid || status === "loading"
              ? "cursor-not-allowed border border-border text-muted"
              : mode === "register"
                ? "bg-indigo-500 text-white hover:opacity-90"
                : "bg-red-500 text-white hover:opacity-90"
          }`}
        >
          {status === "loading"
            ? mode === "register" ? "Sending test message…" : "Removing…"
            : mode === "register" ? "Subscribe & send test message" : "Remove webhook"}
        </button>

        {status === "ok" && (
          <div className="mt-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
            {message}
          </div>
        )}
        {status === "error" && (
          <div className="mt-3 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
            {message}
          </div>
        )}
      </div>

      {/* TG alternative */}
      <div className="rounded-xl border border-border bg-panel/40 p-5 text-xs text-muted">
        <strong className="text-text">Prefer Telegram?</strong> The same hookup works through the bot — DM{" "}
        <a className="text-accent2 hover:underline" href="https://t.me/PhantomEdgeSmartMoneyBot" target="_blank" rel="noopener">
          @PhantomEdgeSmartMoneyBot
        </a>{" "}
        with{" "}
        <code className="rounded bg-panel px-1 text-[10px]">/discord &lt;your-webhook-url&gt;</code>.
      </div>

      <div className="rounded-xl border border-border bg-panel/40 p-5 text-xs text-muted">
        <div className="mb-2 font-semibold text-text">What you'll see in your channel</div>
        Each signal arrives as a Discord embed: token symbol, score, buyer count, combined buy volume, liquidity, and a link back to
        the full signal page on smart-money-sol.vercel.app. Embeds are color-coded by score and signal kind — purple for fresh
        clusters, green for high-confidence (≥70), cyan for stealth, red for holder bleed.
      </div>
    </div>
  );
}

function Step({ n, title, body }: { n: number; title: string; body: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-bg text-xs font-bold text-text">
        {n}
      </span>
      <div>
        <div className="font-medium text-text">{title}</div>
        <div className="mt-0.5 text-xs text-muted">{body}</div>
      </div>
    </li>
  );
}
