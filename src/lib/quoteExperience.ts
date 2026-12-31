// Pure helpers for the full-screen quote experience (presentation only).
// Nothing here changes a price, a booking amount or a payment authorization.
import type { QuoteOption } from "../services/quoteStatusService";

/** Reassurance shown while pricing runs, by time since the quote was submitted. */
export const WAITING_STAGES = [
  { fromS: 0, message: "Your prices will appear here automatically. No need to refresh." },
  { fromS: 45, message: "We’re still preparing your quote. There’s nothing else you need to do." },
  { fromS: 90, message: "Thank you for your patience. Your prices will appear automatically when ready." },
  { fromS: 180, message: "This is taking a little longer than usual. Your request is safely recorded." },
] as const;

/** After this long the "Usually 2–3 minutes" estimate is replaced. */
export const EXTENDED_WAIT_S = 180;
export const USUAL_ESTIMATE = "Usually 2–3 minutes";
export const EXTENDED_ESTIMATE = "Taking longer than usual";

/** Index into WAITING_STAGES for an elapsed time in milliseconds. */
export function waitingStage(elapsedMs: number): number {
  const s = Math.max(0, elapsedMs) / 1000;
  let stage = 0;
  WAITING_STAGES.forEach((st, i) => {
    if (s >= st.fromS) stage = i;
  });
  return stage;
}

/** "0:07", "1:24", "12:03": whole seconds since submission, never negative. */
export function formatElapsed(elapsedMs: number): string {
  const total = Math.max(0, Math.floor(elapsedMs / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** A dollar amount as integer cents, or null when it is not a usable positive amount. */
export function toCents(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100);
}

/**
 * How much less Silver costs than Gold, in cents, from the two approved
 * customer-facing totals. Null unless both totals are valid and Silver is
 * strictly lower, so a zero, negative or invented saving is never shown.
 */
export function silverSavingsCents(options: QuoteOption[]): number | null {
  const silver = toCents(options.find((o) => o.package === "silver")?.total);
  const gold = toCents(options.find((o) => o.package === "gold")?.total);
  if (silver == null || gold == null) return null;
  const diff = gold - silver;
  return diff > 0 ? diff : null;
}

/** Cents as US dollars, e.g. 27312 -> "$273.12". */
export function formatCents(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}
