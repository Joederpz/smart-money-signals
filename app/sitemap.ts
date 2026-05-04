import { MetadataRoute } from "next";
import { publicClient } from "@/lib/db";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = "https://smart-money-sol.vercel.app";

  const staticPages: MetadataRoute.Sitemap = [
    { url: base, changeFrequency: "always", priority: 1 },
    { url: `${base}/leaderboard`, changeFrequency: "hourly", priority: 0.9 },
    { url: `${base}/trending`, changeFrequency: "hourly", priority: 0.9 },
    { url: `${base}/stats`, changeFrequency: "hourly", priority: 0.8 },
    { url: `${base}/heatmap`, changeFrequency: "hourly", priority: 0.8 },
    { url: `${base}/simulate`, changeFrequency: "daily", priority: 0.7 },
    { url: `${base}/compare`, changeFrequency: "weekly", priority: 0.6 },
    { url: `${base}/search`, changeFrequency: "weekly", priority: 0.6 },
    { url: `${base}/about`, changeFrequency: "monthly", priority: 0.5 }
  ];

  const sb = publicClient();
  if (!sb) return staticPages;

  const [{ data: signals }, { data: tokens }] = await Promise.all([
    sb.from("signals").select("id, detected_at").order("detected_at", { ascending: false }).limit(200),
    sb.from("signals").select("token_address, detected_at").order("detected_at", { ascending: false }).limit(200)
  ]);

  const signalPages: MetadataRoute.Sitemap = (signals || []).map((s: any) => ({
    url: `${base}/signal/${s.id}`,
    lastModified: new Date(s.detected_at),
    changeFrequency: "daily",
    priority: 0.8
  }));

  const seen = new Set<string>();
  const tokenPages: MetadataRoute.Sitemap = [];
  for (const t of tokens || []) {
    if (seen.has(t.token_address)) continue;
    seen.add(t.token_address);
    tokenPages.push({
      url: `${base}/token/${t.token_address}`,
      lastModified: new Date(t.detected_at),
      changeFrequency: "daily",
      priority: 0.7
    });
  }

  return [...staticPages, ...signalPages, ...tokenPages];
}
