/**
 * Signal detail loading state.
 * Matches the layout of the actual page so the transition feels seamless.
 */
export default function SignalLoading() {
  return (
    <div className="space-y-6">
      {/* Header skeleton */}
      <div className="glass rounded-2xl p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1">
            <div className="flex items-center gap-3">
              <div className="h-8 w-32 animate-pulse rounded bg-panel2" />
              <div className="h-5 w-20 animate-pulse rounded-md bg-panel2" />
            </div>
            <div className="mt-2 h-3 w-64 animate-pulse rounded bg-panel2" />
          </div>
          <div className="flex flex-col items-end gap-3">
            <div className="text-right">
              <div className="h-10 w-16 animate-pulse rounded bg-panel2" />
              <div className="mt-1 h-2 w-12 animate-pulse rounded bg-panel2" />
            </div>
            <div className="h-9 w-28 animate-pulse rounded-md bg-panel2" />
          </div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 border-t border-border pt-4 md:grid-cols-5">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i}>
              <div className="h-2 w-16 animate-pulse rounded bg-panel2" />
              <div className="mt-1 h-4 w-20 animate-pulse rounded bg-panel2" />
            </div>
          ))}
        </div>
      </div>

      {/* Performance receipts skeleton */}
      <div className="glass rounded-2xl p-6">
        <div className="h-5 w-44 animate-pulse rounded bg-panel2" />
        <div className="mt-2 h-3 w-72 animate-pulse rounded bg-panel2" />
        <div className="mt-3 mb-3 rounded-xl border border-green/40 bg-gradient-to-r from-green/10 via-accent2/5 to-transparent p-5">
          <div className="h-3 w-44 animate-pulse rounded bg-panel2" />
          <div className="mt-1 h-9 w-32 animate-pulse rounded bg-panel2" />
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="rounded-lg border border-border bg-panel2 p-3">
              <div className="h-2 w-12 animate-pulse rounded bg-panel" />
              <div className="mt-1 h-6 w-20 animate-pulse rounded bg-panel" />
              <div className="mt-2 h-1 w-full animate-pulse rounded-full bg-panel" />
            </div>
          ))}
        </div>
      </div>

      {/* Chart skeleton */}
      <div className="glass rounded-2xl p-6">
        <div className="h-5 w-32 animate-pulse rounded bg-panel2" />
        <div className="mt-4 h-64 animate-pulse rounded-lg bg-panel2" />
      </div>

      {/* Buyers list skeleton */}
      <div className="glass rounded-2xl p-6">
        <div className="h-5 w-40 animate-pulse rounded bg-panel2" />
        <div className="mt-4 space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center justify-between border-b border-border/50 pb-2">
              <div className="flex-1">
                <div className="h-4 w-32 animate-pulse rounded bg-panel2" />
                <div className="mt-1 h-2 w-48 animate-pulse rounded bg-panel2" />
              </div>
              <div className="h-3 w-20 animate-pulse rounded bg-panel2" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
