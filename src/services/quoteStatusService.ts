import { API_BASE_URL } from "../config/api";
import { classifyResponse, type CheckOutcome, type ServerState } from "../lib/quoteStatusPolling";

export type QuoteOption = {
  package: "silver" | "gold";
  total: number | null;
  /** Absent for U.S. Virgin Islands quotes, which show one total only. */
  payableToRoadAmerica?: number | null;
  payableToCarrierAtDelivery?: number | null;
  bookingUrl: string;
};

export type QuoteStatus = {
  state: ServerState;
  reason?: string;
  reference?: string;
  vehicle?: string | null;
  pickup?: string | null;
  delivery?: string | null;
  transportType?: string | null;
  goldOnly?: boolean;
  options?: QuoteOption[];
  bookedPackage?: "silver" | "gold" | null;
  paymentAuthorized?: boolean;
  bookingConfirmed?: boolean;
  continueUrl?: string | null;
  viewUrl?: string | null;
  usvi?: UsviRoute | null;
};

/** U.S. Virgin Islands route details (null for other deliveries). */
export type UsviRoute =
  | { identified: true; island: string; arrivalPort: string; departurePort: string; viaOtherIsland: boolean }
  | { identified: false; departurePort: string };

export type StatusCheck = { outcome: CheckOutcome; status: QuoteStatus | null };

/**
 * One read-only status check. Never throws: network failures are reported as
 * a retryable outcome so the screen can decide what to show.
 */
export async function checkQuoteStatus(statusToken: string, signal?: AbortSignal): Promise<StatusCheck> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/quote-status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ statusToken }),
      cache: "no-store",
      signal,
    });
    const body = await res.json().catch(() => null);
    const outcome = classifyResponse(res.status, body);
    return { outcome, status: outcome.kind === "state" ? (body as QuoteStatus) : null };
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") throw err;
    return { outcome: { kind: "retryable" }, status: null };
  }
}
