/**
 * Root loading state — shown during route transitions when data is being fetched.
 * Skeleton matches the typical page layout so the swap feels seamless.
 */
export default function RootLoading() {
  return (
    <div className="space-y-6">
      {/* Hero skeleton */}
      <div className="glass rounded-2xl p-8">
        <div className="mb-3 h-6 w-48 animate-pulse rounded-full bg-panel2" />
        <div className="h-10 w-3/4 animate-pulse rounded-md bg-panel2 md:h-12" />
        <div className="mt-3 h-4 w-2/3 animate-pulse rounded-md bg-panel2" />
        <div className="mt-2 h-4 w-1/2 animate-pulse rounded-md bg-panel2" />
        <div className="mt-7 grid grid-cols-2 gap-3 md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="rounded-xl border border-border bg-panel/50 p-4">
              <div className="h-3 w-20 animate-pulse rounded bg-panel2" />
              <div className="mt-2 h-8 w-24 animate-pulse rounded bg-panel2" />
            </div>
          ))}
        </div>
      </div>

      {/* Card grid skeleton */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="glass rounded-2xl p-5">
            <div className="flex items-start justify-between gap-4">
              <div className="flex-1">
                <div className="h-6 w-32 animate-pulse rounded bg-panel2" />
                <div className="mt-2 h-3 w-40 animate-pulse rounded bg-panel2" />
              </div>
              <div className="h-14 w-14 animate-pulse rounded-xl bg-panel2" />
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[0, 1, 2, 3].map((j) => (
                <div key={j}>
                  <div className="h-2 w-12 animate-pulse rounded bg-panel2" />
                  <div className="mt-1 h-4 w-16 animate-pulse rounded bg-panel2" />
                </div>
              ))}
            </div>
            <div className="mt-4 h-3 w-full animate-pulse rounded bg-panel2" />
          </div>
        ))}
      </div>
    </div>
  );
}
