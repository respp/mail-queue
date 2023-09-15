export interface BackoffOptions {
  baseMs: number;
  capMs: number;
}

export const defaultBackoff: BackoffOptions = { baseMs: 2_000, capMs: 10 * 60_000 };

// Exponential with "equal jitter": half of the delay is fixed and half is
// random, so a burst of failures doesn't come back all in the same second
// and a retry is never immediate.
export function backoffMs(attempt: number, opts = defaultBackoff, random = Math.random): number {
  const exp = Math.min(opts.capMs, opts.baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(exp / 2 + random() * (exp / 2));
}
