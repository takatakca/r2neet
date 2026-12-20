/**
 * Quote refresh resilience (live FAIL 2026-12-19 after PR #100):
 * Basic 3h $155.22, tap Deep — total cleared to "—" and never filled
 * $160.97. The pick-family switch clears the stale quote, then a single
 * quote request that hits a transient failure (deploy-window 503 /
 * network blip) left the footer empty forever: no retry, and the error
 * toast was the only trace. Retry transient failures with backoff so
 * the total always lands; real 4xx validation errors still surface at
 * once.
 */
export const QUOTE_RETRY_DELAYS_MS = [350, 700, 1400] as const;

export function isRetryableQuoteError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number') return status === 0 || status >= 500;
  // Non-API throw (offline fetch TypeError etc.) is transient by nature.
  return true;
}
