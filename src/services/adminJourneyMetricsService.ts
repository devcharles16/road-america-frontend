// Admin-only Customer Journey & Conversion report (aggregates only).
import { fetchWithAuth } from "./apiClient";

export type Timing = { count: number; medianSeconds: number | null; averageSeconds: number | null; p90Seconds: number | null };
export type GroupRow = { key: string; source?: string; medium?: string; requests: number; approved: number; completed: number; conversionRate: number | null };
export type ChannelRow = { key: string; label: string; bookingOpened: number; packageSelected: number; bookingCompleted: number; conversionOfOpened: number | null };
export type PackageStats = {
  eligibleQuotes: number; cardViewed: number; cardViewRate: number | null; summaryViewed: number; anyPriceExposure: number; exposureRate: number | null;
  selected: number; selectionRate: number | null; completed: number; completionRate: number | null; viewToBookRate: number | null;
};
export type FunnelStage = { event: string; label: string; count: number; ofRequests: number | null; ofPrevious: number | null; dropOff: number | null };

export type JourneyMetrics = {
  range: { from: string; to: string; observationDays: number; generatedAt: string };
  truncated: boolean;
  totals: {
    quoteRequests: number;
    pricingApproved: number;
    manualReview: number;
    confirmationShown: number;
    pricesViewed: number;
    approvedNotViewedOnWebsite: number;
    packageSelected: number;
    bookingCompleted: number;
    bookingCanceled: number;
  };
  rates: {
    approvalRate: number | null;
    viewRateOfApproved: number | null;
    bookingConversionRate: number | null;
    bookingConversionOfApproved: number | null;
    authorizationRate: number | null;
    captureRate: number | null;
  };
  funnel: FunnelStage[];
  channels: {
    rows: ChannelRow[];
    combined: { bookingOpened: number; packageSelected: number; bookingCompleted: number; conversionOfOpened: number | null };
    websiteExposure: { approved: number; viewedOnWebsite: number; viewRate: number | null; bookedAfterWebsiteView: number; bookedViaWebsite: number; bookedViaEmailAfterWebsiteView: number; viewToBookRate: number | null };
  };
  packages: {
    silver: PackageStats;
    gold: PackageStats;
    summary: { bothEligible: number; bothCardsViewed: number; bothPricesSeen: number; bothPricesSeenRate: number | null; goldOnlyQuotes: number; silverShareOfSelections: number | null; goldShareOfSelections: number | null };
  };
  outcomes: { key: string; label: string; count: number; ofRequests: number | null }[];
  payments: {
    checkoutStarted: number; authorized: number; captured: number;
    source: "payment_records" | "unavailable";
    outstandingHolds: number | null; outstandingAuthorizedCents: number | null; paymentsCaptured: number | null; grossPaymentsCollectedCents: number | null;
  };
  timing: { submissionToApproval: Timing; approvalToPricesViewed: Timing; pricesViewedToPackageSelected: Timing; pricesViewedToBookingCompleted: Timing };
  departures: {
    departedWhileWaiting: number;
    byWaitInterval: { interval: string; left: number; returnedToScreen: number; laterOpenedBooking: number; booked: number }[];
    returning: { departedThenReturnedToScreen: number; departedThenBookedFromEmail: number };
  };
  abandonment: { observationDays: number; eligible: number; abandoned: number; stillObserving: number; abandonmentRate: number | null };
  devices: GroupRow[];
  sources: GroupRow[];
  campaigns: GroupRow[];
  landingPages: GroupRow[];
  failures: {
    statusErrors: { events: number; journeys: number; rateOfRequests: number | null };
    screenErrorsShown: { events: number; journeys: number; rateOfScreens: number | null };
    timeoutsShown: { journeys: number; rateOfScreens: number | null };
    bookingApiErrors: { events: number; journeys: number };
    checkoutPaymentFailures: { events: number; journeys: number; rateOfCheckouts: number | null };
    captureFailures: { events: number; journeys: number };
  };
};

export async function getJourneyMetrics(params: { from: string; to: string; observationDays: number }): Promise<JourneyMetrics> {
  const qs = new URLSearchParams({ from: params.from, to: params.to, observationDays: String(params.observationDays) });
  const res = await fetchWithAuth(`/api/admin/journey-metrics?${qs}`, { method: "GET" });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message = (body as { error?: string } | null)?.error;
    throw new Error(res.status === 403 ? "Only admins can view journey metrics." : message || "Journey metrics are unavailable right now.");
  }
  return body as JourneyMetrics;
}
