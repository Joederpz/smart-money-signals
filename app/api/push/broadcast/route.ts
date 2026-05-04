/**
 * Internal endpoint called by detect-signals cron to push web notifications.
 * Requires VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY env vars.
 * Generate with: npx web-push generate-vapid-keys
 */
import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) {
    return NextResponse.json({ ok: false, reason: "VAPID keys not configured" });
  }

  const { payload } = await req.json();
  const sb = adminClient();
  const { data: subs } = await sb.from("push_subscriptions").select("endpoint, subscription");
  if (!subs?.length) return NextResponse.json({ ok: true, sent: 0 });

  // Dynamic import so build doesn't fail if web-push isn't installed
  let webpush: any;
  try {
    webpush = await import("web-push");
    webpush.setVapidDetails(`mailto:${process.env.VAPID_EMAIL || "admin@example.com"}`, publicKey, privateKey);
  } catch {
    return NextResponse.json({ ok: false, reason: "web-push package not installed" });
  }

  let sent = 0;
  const expired: string[] = [];
  for (const row of subs) {
    try {
      const sub = JSON.parse(row.subscription);
      await webpush.sendNotification(sub, JSON.stringify(payload));
      sent++;
    } catch (e: any) {
      if (e.statusCode === 410 || e.statusCode === 404) expired.push(row.endpoint);
    }
  }

  if (expired.length) {
    await sb.from("push_subscriptions").delete().in("endpoint", expired);
  }

  return NextResponse.json({ ok: true, sent, expired: expired.length });
}
