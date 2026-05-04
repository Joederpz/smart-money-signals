"use client";
import { useEffect, useState } from "react";

const VAPID_PUBLIC = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || "";

function urlBase64ToUint8Array(base64String: string) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export function PushButton() {
  const [state, setState] = useState<"idle" | "subscribed" | "denied" | "unsupported">("idle");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      setState("unsupported");
      return;
    }
    navigator.serviceWorker.register("/sw.js").catch(() => {});
    Notification.permission === "denied" && setState("denied");
  }, []);

  async function toggle() {
    if (state === "subscribed") {
      setLoading(true);
      try {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          await fetch("/api/push/subscribe", {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ endpoint: sub.endpoint })
          });
          await sub.unsubscribe();
        }
        setState("idle");
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!VAPID_PUBLIC) return;
    setLoading(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { setState("denied"); return; }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC)
      });
      await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subscription: sub })
      });
      setState("subscribed");
    } catch {
      setState("denied");
    } finally {
      setLoading(false);
    }
  }

  if (state === "unsupported" || !VAPID_PUBLIC) return null;

  return (
    <button
      onClick={toggle}
      disabled={loading || state === "denied"}
      title={state === "denied" ? "Notifications blocked — enable in browser settings" : state === "subscribed" ? "Click to disable push alerts" : "Enable push notifications"}
      className={`rounded-md border px-3 py-1.5 text-xs font-medium transition ${
        state === "subscribed"
          ? "border-green/40 bg-green/10 text-green hover:bg-green/20"
          : state === "denied"
          ? "cursor-not-allowed border-border text-muted opacity-50"
          : "border-border bg-panel hover:border-accent hover:text-accent"
      }`}
    >
      {loading ? "…" : state === "subscribed" ? "🔔 Push on" : state === "denied" ? "🚫 Blocked" : "🔔 Push alerts"}
    </button>
  );
}
