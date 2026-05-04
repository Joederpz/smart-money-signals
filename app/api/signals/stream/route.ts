/**
 * Server-Sent Events stream of new signals.
 * Client connects via EventSource and receives "signal" events as they fire.
 */
import { publicClient } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const encoder = new TextEncoder();
  let lastId = 0;

  const stream = new ReadableStream({
    async start(controller) {
      const sb = publicClient();
      if (sb) {
        const { data } = await sb.from("signals").select("id").order("id", { ascending: false }).limit(1);
        lastId = data?.[0]?.id || 0;
      }

      controller.enqueue(encoder.encode(`event: ready\ndata: {"lastId":${lastId}}\n\n`));

      const interval = setInterval(async () => {
        try {
          if (!sb) return;
          const { data } = await sb
            .from("signals")
            .select("*")
            .gt("id", lastId)
            .order("id", { ascending: true })
            .limit(20);
          if (data?.length) {
            for (const s of data) {
              controller.enqueue(encoder.encode(`event: signal\ndata: ${JSON.stringify(s)}\n\n`));
              if (s.id > lastId) lastId = s.id;
            }
          }
          // heartbeat to keep connection alive
          controller.enqueue(encoder.encode(`: hb\n\n`));
        } catch (e) {
          // swallow; next tick will retry
        }
      }, 8000);

      // Cleanup on close
      const abort = () => {
        clearInterval(interval);
        try {
          controller.close();
        } catch {}
      };
      // @ts-ignore
      controller.signal?.addEventListener?.("abort", abort);
    }
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
      connection: "keep-alive"
    }
  });
}
