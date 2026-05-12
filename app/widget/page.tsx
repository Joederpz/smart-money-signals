/**
 * /widget — public embed widget docs.
 * Shows a live preview of the embed and copy-paste code.
 */
"use client";
import { useState } from "react";

const SIZES = [
  { name: "Compact", w: 380, h: 480 },
  { name: "Standard", w: 520, h: 640 },
  { name: "Tall", w: 420, h: 800 }
];

export default function WidgetPage() {
  const [size, setSize] = useState(SIZES[1]);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [copied, setCopied] = useState<"none" | "loader" | "iframe">("none");

  const src = `https://smart-money-sol.vercel.app/embed/feed?theme=${theme}`;
  const sizeKey = size.name.toLowerCase(); // compact / standard / tall

  // Recommended: one-line <script> loader. Same source-of-truth as the iframe,
  // but no manual width/height math.
  const loaderCode = `<div id="sms-feed"></div>
<script async src="https://smart-money-sol.vercel.app/widget.js"
        data-target="#sms-feed"
        data-size="${sizeKey}"
        data-theme="${theme}"></script>`;

  const iframeCode = `<iframe
  src="${src}"
  width="${size.w}"
  height="${size.h}"
  frameborder="0"
  style="border-radius: 16px; border: 1px solid #2a2a3e;"
  loading="lazy"
  title="Smart Money Signals"
></iframe>`;

  function copy(kind: "loader" | "iframe") {
    navigator.clipboard.writeText(kind === "loader" ? loaderCode : iframeCode);
    setCopied(kind);
    setTimeout(() => setCopied("none"), 1500);
  }

  return (
    <div className="space-y-6">
      <div className="glass glow rounded-2xl p-8">
        <h1 className="text-3xl font-bold tracking-tight">Embeddable widget</h1>
        <p className="mt-2 max-w-2xl text-muted">
          Drop a live signal feed onto your blog, Substack, or personal site. Updates automatically as new
          signals fire. Free. No tracking, no auth, no API key.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Controls */}
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Customize</h2>

          <div className="mb-5">
            <label className="mb-2 block text-[10px] uppercase tracking-wider text-muted">Size</label>
            <div className="grid grid-cols-3 gap-2">
              {SIZES.map((s) => (
                <button
                  key={s.name}
                  onClick={() => setSize(s)}
                  className={`rounded-lg border px-3 py-2 text-sm transition ${
                    size.name === s.name
                      ? "border-accent bg-accent/10 text-accent"
                      : "border-border bg-panel2 text-muted hover:border-accent/40"
                  }`}
                >
                  <div className="font-medium">{s.name}</div>
                  <div className="font-mono text-[10px]">
                    {s.w}×{s.h}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="mb-5">
            <label className="mb-2 block text-[10px] uppercase tracking-wider text-muted">Theme</label>
            <div className="grid grid-cols-2 gap-2">
              {(["dark", "light"] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setTheme(t)}
                  className={`rounded-lg border px-3 py-2 text-sm capitalize transition ${
                    theme === t
                      ? "border-accent bg-accent/10 text-accent"
                      : "border-border bg-panel2 text-muted hover:border-accent/40"
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          <div className="mb-2 flex items-center justify-between">
            <label className="text-[10px] uppercase tracking-wider text-muted">
              Recommended · one-line loader
            </label>
            <button
              onClick={() => copy("loader")}
              className="rounded-md bg-accent px-3 py-1 text-xs font-bold text-bg hover:opacity-90"
            >
              {copied === "loader" ? "✓ Copied" : "Copy"}
            </button>
          </div>
          <pre className="overflow-x-auto rounded-lg bg-panel2 p-4 text-[11px] leading-relaxed text-muted">
            <code>{loaderCode}</code>
          </pre>
          <p className="mt-2 text-xs text-muted">
            Drops in anywhere a <code className="rounded bg-panel2 px-1">&lt;script&gt;</code> tag is allowed. Sizes itself automatically.
          </p>

          <div className="mt-5 mb-2 flex items-center justify-between">
            <label className="text-[10px] uppercase tracking-wider text-muted">Alternative · iframe</label>
            <button
              onClick={() => copy("iframe")}
              className="rounded-md border border-border bg-panel2 px-3 py-1 text-xs font-bold text-muted hover:text-text"
            >
              {copied === "iframe" ? "✓ Copied" : "Copy"}
            </button>
          </div>
          <pre className="overflow-x-auto rounded-lg bg-panel2 p-4 text-[11px] leading-relaxed text-muted">
            <code>{iframeCode}</code>
          </pre>
          <p className="mt-3 text-xs text-muted">
            Works in: WordPress, Webflow, Notion (via embed block), Substack (HTML block), any plain HTML page.
          </p>
        </div>

        {/* Preview */}
        <div className="glass rounded-2xl p-6">
          <h2 className="mb-4 text-lg font-semibold">Live preview</h2>
          <div className="flex items-center justify-center rounded-lg bg-panel2 p-3">
            <iframe
              src={src}
              width={Math.min(size.w, 480)}
              height={size.h}
              frameBorder={0}
              style={{ borderRadius: 12, border: "1px solid #2a2a3e" }}
              loading="lazy"
              title="Smart Money Signals preview"
            />
          </div>
          <p className="mt-3 text-center text-xs text-muted">
            ↑ This is exactly what your visitors will see.
          </p>
        </div>
      </div>

      <div className="glass rounded-2xl p-6">
        <h2 className="mb-3 text-lg font-semibold">FAQ</h2>
        <div className="space-y-4 text-sm">
          <div>
            <div className="font-semibold text-text">Do I need an API key?</div>
            <div className="mt-1 text-muted">
              No. The widget reads from our public signal feed. Just paste the iframe.
            </div>
          </div>
          <div>
            <div className="font-semibold text-text">How often does it update?</div>
            <div className="mt-1 text-muted">
              Every 30 seconds, as new signals fire. The feed shows the most recent 10 active signals.
            </div>
          </div>
          <div>
            <div className="font-semibold text-text">Can I attribute signals back to my site?</div>
            <div className="mt-1 text-muted">
              Each signal links to its detail page on smart-money-sol.vercel.app. Add{" "}
              <code className="rounded bg-panel2 px-1">?ref=yourname</code> to the iframe src to pass referral attribution.
            </div>
          </div>
          <div>
            <div className="font-semibold text-text">Mobile responsive?</div>
            <div className="mt-1 text-muted">
              Yes. The embed scales down with the iframe. Use <code className="rounded bg-panel2 px-1">width=&quot;100%&quot;</code> and a fixed height.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
