/**
 * GET /api/tokens/[address]/security
 * Returns Birdeye token security data for a given token address.
 */
import { NextRequest, NextResponse } from "next/server";
import { tokenSecurity } from "@/lib/birdeye";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ address: string }> }
) {
  const { address } = await params;
  if (!address) {
    return NextResponse.json({ error: "address required" }, { status: 400 });
  }
  try {
    const data = await tokenSecurity(address);
    return NextResponse.json({ ok: true, data });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message }, { status: 500 });
  }
}
