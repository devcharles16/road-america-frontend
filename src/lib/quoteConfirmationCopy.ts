// Customer-facing wording for the quote confirmation screen.
//
// Payment timing reuses the booking page's approved terms (server/public/
// booking.html): "authorized, not charged", charged "only after a carrier
// accepts your shipment and we confirm the carrier assignment".
// Package value statements were checked against the Terms page (section 3 and
// 3.5): Silver is the split-payment cash discount, with the carrier balance paid
// directly to the carrier at delivery; the Gold price is locked once the
// booking is confirmed, and Road America pays the carrier.
import type { ScreenState } from "./quoteStatusPolling";

export const CONTACT_PHONE = "(754) 600-5772";
export const CONTACT_PHONE_HREF = "tel:+17546005772";
export const NEW_QUOTE_HREF = "/quote";

export const PACKAGE_COPY = {
  silver: {
    name: "Silver",
    tagline: "Cash Discount",
    fullName: "Silver Cash Discount",
    description: "Save on transportation by paying the remaining carrier balance directly at delivery.",
    payableToRoadAmericaLabel: "Payable to Road America (authorized at booking)",
    carrierLabel: "Payable to the carrier at delivery",
    button: "Book Silver",
  },
  gold: {
    name: "Gold",
    tagline: "All-Inclusive",
    fullName: "Gold All-Inclusive",
    description: "Lock in your price when your booking is confirmed. Road America handles carrier payment, with nothing due at delivery.",
    payableToRoadAmericaLabel: "Total payable to Road America (authorized at booking)",
    carrierLabel: "Carrier balance at delivery",
    button: "Book Gold",
  },
} as const;

export const PAYMENT_TIMING_NOTE =
  "When you book, your card is authorized for the amount payable to Road America, not charged. We charge it only after a carrier accepts your shipment and we confirm the carrier assignment.";

/** U.S. Virgin Islands: one total price; the disclosure refers to that total, with no breakdown. */
export const SINGLE_TOTAL_TIMING_NOTE =
  "When you book, your card is authorized for this total, not charged. We charge it only after a carrier accepts your shipment and we confirm the carrier assignment.";

export const GOLD_ONLY_NOTE = "Shipments to the U.S. Virgin Islands are available with Gold All-Inclusive only.";

export const WAITING_CLOSE_LABEL = "Close and wait for my email";

export type Action = { label: string; href: string; kind: "primary" | "secondary" };
type Copy = { heading: string; body: string[]; announce: string; actions?: Action[] };
type Opts = {
  reason?: string;
  bookedPackage?: "silver" | "gold" | null;
  bookingConfirmed?: boolean;
  optionCount?: number;
  continueUrl?: string | null;
  viewUrl?: string | null;
};

const callUs: Action = { label: `Call ${CONTACT_PHONE}`, href: CONTACT_PHONE_HREF, kind: "secondary" };

export function screenCopy(screen: ScreenState, opts: Opts = {}): Copy {
  switch (screen) {
    case "in_progress":
      return {
        heading: "Your request has been received.",
        body: [
          "We're calculating your shipping options.",
          "You can stay on this page to view your prices or continue with your day. We'll also email your quote when it's ready.",
        ],
        announce: "Your request has been received. We're calculating your shipping options.",
      };
    case "approved":
      if ((opts.optionCount ?? 2) === 1) {
        return {
          heading: "Your shipping quote is ready.",
          body: ["Your quote will also be emailed to you."],
          announce: "Your shipping quote is ready.",
        };
      }
      return {
        heading: "Your shipping options are ready.",
        body: ["Choose the option that works best for you. Your quote will also be emailed to you."],
        announce: "Your shipping options are ready.",
      };
    case "review":
      return {
        heading: "Your quote needs a quick review.",
        body: [
          "Our team is reviewing your shipment details to confirm your price. We'll email your quote as soon as it's ready.",
          `Questions? Call us at ${CONTACT_PHONE}.`,
        ],
        announce: "Your quote needs a quick review. We'll email it to you as soon as it's ready.",
      };
    case "timeout":
      return {
        heading: "This is taking a little longer than usual.",
        body: [
          "Your request is saved and we're still working on it. We'll email your quote as soon as it's ready, so you can close this page at any time.",
        ],
        announce: "This is taking longer than usual. We'll email your quote as soon as it's ready.",
      };
    case "error":
      return {
        heading: "We couldn't load your prices right now.",
        body: [
          "Your request is saved and nothing else is needed from you. We'll email your quote as soon as it's ready.",
        ],
        announce: "We couldn't load your prices right now. Your request is saved.",
      };
    case "booked": {
      const pkg = opts.bookedPackage ? PACKAGE_COPY[opts.bookedPackage].fullName : null;
      if (opts.bookingConfirmed) {
        return {
          heading: "Your booking is confirmed.",
          body: [
            pkg ? `You booked ${pkg}.` : "This quote has a confirmed booking.",
            "Your payment is authorized, not charged. We'll be in touch with next steps.",
          ],
          announce: "Your booking is confirmed.",
          actions: [...(opts.viewUrl ? [{ label: "View Booking", href: opts.viewUrl, kind: "primary" as const }] : []), callUs],
        };
      }
      return {
        heading: "Your booking is in progress.",
        body: [
          pkg ? `You selected ${pkg}. Continue where you left off to finish booking.` : "A booking is already in progress for this quote.",
          ...(opts.continueUrl ? [] : ["Use the link in your quote email to continue, or call us for help."]),
        ],
        announce: "Your booking is in progress.",
        actions: [...(opts.continueUrl ? [{ label: "Continue Booking", href: opts.continueUrl, kind: "primary" as const }] : []), callUs],
      };
    }
    case "expired":
      if (opts.reason === "canceled") {
        return {
          heading: "This booking was canceled.",
          body: ["If you'd still like to ship your vehicle, request a new quote. It only takes a few minutes."],
          announce: "This booking was canceled.",
          actions: [{ label: "Request a New Quote", href: NEW_QUOTE_HREF, kind: "primary" }, callUs],
        };
      }
      if (opts.reason === "token_expired") {
        // The confirmation page has timed out; the quote itself is unaffected.
        return {
          heading: "This page has timed out.",
          body: ["Your quote is not affected. Use the booking link in your quote email to see your prices and book."],
          announce: "This page has timed out. Your quote is not affected.",
          actions: [callUs],
        };
      }
      return {
        heading: "This quote has expired.",
        body: ["Expired quotes can't be booked online. Get a new quote in a few minutes."],
        announce: "This quote has expired.",
        actions: [{ label: "Get a New Quote", href: NEW_QUOTE_HREF, kind: "primary" }, callUs],
      };
    case "invalid":
      return {
        heading: "We couldn't find this quote.",
        body: [`Please use the link in your quote email, or call us at ${CONTACT_PHONE}.`],
        announce: "We couldn't find this quote.",
      };
    case "unavailable":
    default:
      return {
        heading: "Your request has been received.",
        body: ["We'll email your quote as soon as it's ready."],
        announce: "Your request has been received.",
      };
  }
}

/** The route for a U.S. Virgin Islands delivery, as short sentences. */
export function usviRouteCopy(
  route: { identified: true; island: string; arrivalPort: string; departurePort: string; viaOtherIsland: boolean } | { identified: false; departurePort: string },
  pickup: string | null | undefined,
): { steps: string[]; pickupNote: string } {
  const from = pickup ? `from ${pickup} ` : "";
  if (!route.identified) {
    return {
      steps: [`Inland transport ${from}to ${route.departurePort}`, "Ocean freight to the U.S. Virgin Islands"],
      pickupNote: "Our team will confirm your arrival port and where to pick up your vehicle before it ships.",
    };
  }
  return {
    steps: [`Inland transport ${from}to ${route.departurePort}`, `Ocean freight to ${route.arrivalPort}`],
    pickupNote: route.viaOtherIsland
      ? `Vehicles for ${route.island} arrive at ${route.arrivalPort}, where you pick up your vehicle. They are not delivered directly to ${route.island}.`
      : `You pick up your vehicle at ${route.arrivalPort}.`,
  };
}
