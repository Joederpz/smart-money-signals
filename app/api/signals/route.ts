import { NextResponse } from "next/server";
import { publicClient } from "@/lib/db";

export const revalidate = 30;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "50"), 200);
  const minScore = parseFloat(url.searchParams.get("min_score") || "0");
  const sb = publicClient();
  if (!sb) return NextResponse.json({ signals: [], error: "db not configured" });
  const { data, error } = await sb
    .from("signals")
    .select("*")
    .gte("score", minScore)
    .order("detected_at", { ascending: false })
    .limit(limit);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ signals: data });
}
