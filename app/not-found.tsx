import Link from "next/link";

export const metadata = {
  title: "Not found · Smart Money Signals",
  description: "This signal or page doesn't exist."
};

export default function NotFound() {
  return (
    <div className="mx-auto max-w-xl py-16 text-center">
      <div
        className="glass relative overflow-hidden rounded-2xl p-10"
        style={{
          background:
            "radial-gradient(600px 200px at 100% 0%, rgba(124,92,255,0.18), transparent), radial-gradient(500px 200px at 0% 100%, rgba(34,211,238,0.12), transparent)"
        }}
      >
        <div className="text-7xl">🦅</div>
        <h1 className="mt-4 text-3xl font-bold tracking-tight">Signal lost</h1>
        <p className="mt-2 text-muted">
          This page doesn&apos;t exist or the signal was culled. Try one of these:
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/"
            className="rounded-md bg-gradient-to-r from-accent to-accent2 px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90"
          >
            ← Back to live signals
          </Link>
          <Link
            href="/track-record"
            className="rounded-md border border-green/40 bg-green/10 px-5 py-2.5 text-sm font-medium text-green hover:bg-green/20"
          >
            Track record
          </Link>
          <Link
            href="/case-study"
            className="rounded-md border border-cyan-400/40 bg-cyan-400/10 px-5 py-2.5 text-sm font-medium text-cyan-300 hover:bg-cyan-400/20"
          >
            Case studies
          </Link>
        </div>
      </div>
    </div>
  );
}
