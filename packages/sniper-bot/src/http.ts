/**
 * fetch() with a hard timeout.
 *
 * Plain fetch() has no timeout, so one hung request (a slow RPC, a stuck price
 * API) used to stall the whole tick. Every outbound HTTP call in the bot goes
 * through this helper instead.
 */

const DEFAULT_TIMEOUT_MS = Number(process.env.HTTP_TIMEOUT_MS ?? 10_000);

export async function fetchWithTimeout(
  input: string | URL | Request,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
  try {
    return await fetch(input, { ...init, signal });
  } catch (e: any) {
    if (e?.name === "TimeoutError" || timeoutSignal.aborted) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      throw new Error(`request timed out after ${timeoutMs}ms: ${url.split("?")[0]}`);
    }
    throw e;
  }
}
