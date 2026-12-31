// Pure scheduling and display rules for the quote confirmation screen.
// No timers, network or React here, so every rule can be unit tested.

/** Checks every 5 s for the first 2 minutes, then every 10 s. */
export const FAST_INTERVAL_MS = 5_000;
export const FAST_PHASE_MS = 2 * 60_000;
export const SLOW_INTERVAL_MS = 10_000;
/** After 10 minutes the screen stops checking and shows the "taking longer" state. */
export const TIMEOUT_MS = 10 * 60_000;
/** Consecutive failed checks before the screen shows the temporary-error state. */
export const MAX_CONSECUTIVE_ERRORS = 3;

export type ServerState = "in_progress" | "approved" | "review" | "booked" | "expired" | "invalid";
export type ScreenState = ServerState | "timeout" | "error" | "unavailable";

/** States after which the screen never checks again on its own. */
export function isFinalState(state: ScreenState): boolean {
  return state !== "in_progress";
}

/**
 * Milliseconds until the next check, measured from submission, or null when
 * the waiting period is over (show the timeout state).
 */
export function nextDelayMs(elapsedMs: number): number | null {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return FAST_INTERVAL_MS;
  if (elapsedMs >= TIMEOUT_MS) return null;
  const interval = elapsedMs < FAST_PHASE_MS ? FAST_INTERVAL_MS : SLOW_INTERVAL_MS;
  return Math.min(interval, TIMEOUT_MS - elapsedMs);
}

/** Worst-case number of automatic checks for one quote (used by tests and the rate limit). */
export function maxScheduledChecks(): number {
  let n = 1; // the first, immediate check
  let t = 0;
  for (;;) {
    const d = nextDelayMs(t);
    if (d == null) return n;
    t += d;
    n += 1;
  }
}

export type CheckOutcome =
  | { kind: "state"; state: ServerState }
  | { kind: "retryable" } // network failure, 5xx, 429
  | { kind: "final_error" }; // a response the screen can't use

/** Maps an HTTP result from POST /api/quote-status to an outcome. */
export function classifyResponse(httpStatus: number, body: unknown): CheckOutcome {
  const state = (body as { state?: unknown } | null)?.state;
  const known: ServerState[] = ["in_progress", "approved", "review", "booked", "expired", "invalid"];
  if (httpStatus >= 200 && httpStatus < 300 && typeof state === "string" && (known as string[]).includes(state)) {
    return { kind: "state", state: state as ServerState };
  }
  if ((httpStatus === 401 || httpStatus === 404) && (state === "expired" || state === "invalid")) {
    return { kind: "state", state };
  }
  if (httpStatus === 0 || httpStatus === 429 || httpStatus >= 500) return { kind: "retryable" };
  return { kind: "final_error" };
}

/** "$1,800.18" style; null-safe. */
export function formatUsd(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
}

/** Which waiting-time interval a moment falls in, for departure analytics. */
export function waitBucket(elapsedMs: number): string {
  const s = Math.max(0, elapsedMs) / 1000;
  if (s < 30) return "0-30s";
  if (s < 60) return "30-60s";
  if (s < 120) return "1-2m";
  if (s < 180) return "2-3m";
  if (s < 300) return "3-5m";
  if (s < 600) return "5-10m";
  return "10m+";
}
