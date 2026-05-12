/**
 * GET /api/debug/tweet-engagement
 *
 * Pulls public_metrics for the Sprint 4 launch tweets in one batched call to
 * X's GET /2/tweets endpoint and ranks them by what most needs a human reply.
 *
 * Saves Phillion / the user from juggling 8 browser tabs.
 *
 * Auth: Bearer DEBUG_KEY
 *
 * Query params:
 *   ?ids=A,B,C   — comma-separated tweet IDs (defaults to the 8 launch tweets)
 *   ?format=html — render a tiny HTML table instead of JSON (browser-friendly)
 */
import { NextRequest, NextResponse } from "next/server";
import { xGet } from "@/lib/xpost";

export const dynamic = "force-dynamic";

// The 8 tweets we fired today — keep this in sync with LAUNCH_TWEETS_WEEK.md.
// Order matters: shown in this order in the response so the marquee tweet is first.
const DEFAULT_TWEETS: Array<{ id: string; label: string }> = [
  { id: "2054145138180358622", label: "① SDK + backtest receipt" },
  { id: "2054145609603444902", label: "② Embed widget one-liner" },
  { id: "2054145653228400663", label: "③ Discord self-service hookup" },
  { id: "2054145853883891739", label: "③ᵣ Discord — correction reply" },
  { id: "2054145915607306577", label: "④ Public /status board" },
  { id: "2054145990412702133", label: "⑤ Architecture diagram on /about" },
  { id: "2054146062558884287", label: "⑥ UX polish pass" },
  { id: "2054146162580431296", label: "⑦ Sprint 4 wrap thread (head)" },
  { id: "2054146229022429264", label: "⑧ Sprint 4 wrap thread (reply)" }
];

type PublicMetrics = {
  retweet_count: number;
  reply_count: number;
  like_count: number;
  quote_count: number;
  bookmark_count?: number;
  impression_count?: number;
};

type TweetResp = {
  data?: Array<{
    id: string;
    text: string;
    public_metrics: PublicMetrics;
  }>;
  errors?: Array<{ title: string; detail: string; resource_id?: string }>;
};

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (!process.env.DEBUG_KEY || auth !== `Bearer ${process.env.DEBUG_KEY}`) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const u = new URL(req.url);
  const idsParam = u.searchParams.get("ids");
  const format = u.searchParams.get("format") || "json";
  const tweets = idsParam
    ? idsParam.split(",").map((id, i) => ({ id: id.trim(), label: `#${i + 1}` }))
    : DEFAULT_TWEETS;

  const idsCsv = tweets.map((t) => t.id).join(",");

  // X batches up to 100 tweets per /2/tweets call — we're well under.
  const res = await xGet<TweetResp>(
    `/2/tweets?ids=${encodeURIComponent(idsCsv)}&tweet.fields=public_metrics,text`
  );

  if (!res.ok || !res.data) {
    return NextResponse.json(
      { ok: false, error: res.error || "x_api_failed", status: res.status },
      { status: 502 }
    );
  }

  // Merge X response back into our labeled list (preserve order, fill missing).
  const byId = new Map((res.data.data || []).map((t) => [t.id, t]));
  const rows = tweets.map(({ id, label }) => {
    const t = byId.get(id);
    const m = t?.public_metrics;
    const replies = m?.reply_count ?? 0;
    const quotes = m?.quote_count ?? 0;
    const likes = m?.like_count ?? 0;
    const rts = m?.retweet_count ?? 0;
    const imps = m?.impression_count ?? null;
    const bookmarks = m?.bookmark_count ?? null;
    const needsAttention = replies > 0 || quotes > 0;
    const engagementScore = replies * 5 + quotes * 3 + rts * 2 + likes;
    return {
      id,
      label,
      url: `https://x.com/Smart_MoneySol/status/${id}`,
      found: !!t,
      metrics: {
        replies,
        quotes,
        retweets: rts,
        likes,
        bookmarks,
        impressions: imps
      },
      needs_attention: needsAttention,
      engagement_score: engagementScore
    };
  });

  // Sort priority list by what needs replying to most.
  const priorityReplies = [...rows]
    .filter((r) => r.metrics.replies > 0 || r.metrics.quotes > 0)
    .sort((a, b) => b.metrics.replies + b.metrics.quotes - (a.metrics.replies + a.metrics.quotes));

  const totals = rows.reduce(
    (acc, r) => ({
      replies: acc.replies + r.metrics.replies,
      quotes: acc.quotes + r.metrics.quotes,
      retweets: acc.retweets + r.metrics.retweets,
      likes: acc.likes + r.metrics.likes,
      bookmarks: acc.bookmarks + (r.metrics.bookmarks ?? 0),
      impressions: acc.impressions + (r.metrics.impressions ?? 0)
    }),
    { replies: 0, quotes: 0, retweets: 0, likes: 0, bookmarks: 0, impressions: 0 }
  );

  const payload = {
    ok: true,
    fetched_at: new Date().toISOString(),
    tweets: rows,
    priority_replies: priorityReplies,
    totals,
    notes: [
      priorityReplies.length === 0
        ? "No replies or quotes yet. Check back in 30-60 min — engagement velocity matters."
        : `${priorityReplies.length} tweet(s) need a reply. Open the priority_replies URLs first.`,
      "X free tier won't return the actual reply text — click each URL to see and respond.",
      "Re-run this endpoint anytime; data is live."
    ]
  };

  if (format === "html") {
    return new NextResponse(renderHtml(payload), {
      headers: { "content-type": "text/html; charset=utf-8" }
    });
  }
  return NextResponse.json(payload);
}

// Tiny inline HTML view for browser-paste convenience.
function renderHtml(p: {
  fetched_at: string;
  tweets: Array<{
    id: string;
    label: string;
    url: string;
    metrics: { replies: number; quotes: number; retweets: number; likes: number; impressions: number | null };
    needs_attention: boolean;
    engagement_score: number;
  }>;
  totals: { replies: number; quotes: number; retweets: number; likes: number; impressions: number };
  priority_replies: Array<{ url: string; label: string; metrics: { replies: number; quotes: number } }>;
}): string {
  const row = (t: (typeof p.tweets)[number]) => `
    <tr style="background:${t.needs_attention ? "#3a1e1e" : "transparent"}">
      <td style="padding:8px;border-bottom:1px solid #222">
        <a href="${t.url}" target="_blank" style="color:#7cf">${t.label}</a>
      </td>
      <td style="padding:8px;text-align:right;border-bottom:1px solid #222">${t.metrics.replies}</td>
      <td style="padding:8px;text-align:right;border-bottom:1px solid #222">${t.metrics.quotes}</td>
      <td style="padding:8px;text-align:right;border-bottom:1px solid #222">${t.metrics.retweets}</td>
      <td style="padding:8px;text-align:right;border-bottom:1px solid #222">${t.metrics.likes}</td>
      <td style="padding:8px;text-align:right;border-bottom:1px solid #222">${t.metrics.impressions ?? "—"}</td>
      <td style="padding:8px;text-align:right;border-bottom:1px solid #222"><strong>${t.engagement_score}</strong></td>
    </tr>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>SMS tweet engagement</title>
<style>body{font:14px ui-monospace,Menlo,monospace;background:#0a0a14;color:#e7e7ee;padding:24px;max-width:1100px;margin:0 auto}
a{color:#7cf;text-decoration:none}a:hover{text-decoration:underline}
h1{margin:0 0 4px}.muted{color:#888}table{width:100%;border-collapse:collapse;margin-top:20px}
th{padding:8px;text-align:left;border-bottom:1px solid #444;background:#11111a;font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:1px;color:#8a8a99}
th.r{text-align:right}.warn{padding:12px;background:#3a1e1e;border-radius:6px;margin:14px 0}.ok{padding:12px;background:#1e3a2a;border-radius:6px;margin:14px 0}</style></head>
<body>
<h1>Sprint 4 tweet engagement</h1>
<div class="muted">Fetched ${new Date(p.fetched_at).toUTCString()}</div>

${
  p.priority_replies.length > 0
    ? `<div class="warn"><strong>Reply now:</strong><br/>${p.priority_replies
        .map(
          (r) =>
            `<a href="${r.url}" target="_blank">${r.label}</a> — ${r.metrics.replies} replies, ${r.metrics.quotes} quotes`
        )
        .join("<br/>")}</div>`
    : `<div class="ok">No replies / quotes yet. Check back in 30-60 min.</div>`
}

<table>
<thead><tr>
<th>Tweet</th>
<th class="r">Reply</th>
<th class="r">Quote</th>
<th class="r">RT</th>
<th class="r">Like</th>
<th class="r">Impr.</th>
<th class="r">Score</th>
</tr></thead>
<tbody>
${p.tweets.map(row).join("")}
<tr style="font-weight:700;background:#11111a">
<td style="padding:8px">TOTAL</td>
<td style="padding:8px;text-align:right">${p.totals.replies}</td>
<td style="padding:8px;text-align:right">${p.totals.quotes}</td>
<td style="padding:8px;text-align:right">${p.totals.retweets}</td>
<td style="padding:8px;text-align:right">${p.totals.likes}</td>
<td style="padding:8px;text-align:right">${p.totals.impressions || "—"}</td>
<td style="padding:8px;text-align:right">—</td>
</tr>
</tbody></table>
<p class="muted" style="margin-top:20px">Score = replies×5 + quotes×3 + retweets×2 + likes. Hover-priority on what to engage with first.</p>
</body></html>`;
}
