// Reads Stripe's actual deadline for capturing a manual-capture card authorization.
//
// Source: the PaymentIntent's latest Charge, which the webhook already retrieves with
// expand: ['latest_charge'] (no extra Stripe request):
//   paymentIntent.latest_charge.payment_method_details.card.capture_before
// Stripe documents it as "a future timestamp at which the charge will be automatically
// refunded if uncaptured" — a Unix timestamp in SECONDS.
//
// Pure function: no Stripe or database access, never throws, and returns only a timestamp and a
// short reason code. Nothing from the charge (card brand, last digits, billing data) is returned
// or logged.
//
// When the deadline is missing, not expanded, or not a believable value, the result is null.
// The 7-day estimate is deliberately NOT substituted: null means "Stripe gave no deadline".

// A real deadline is in the future when the webhook confirms the hold (status requires_capture).
// Allowed window around "now":
//   - up to 1 day in the past: tolerates clock differences and a delayed webhook delivery;
//   - up to 400 days ahead: well beyond any card authorization window, but rejects values that
//     were clearly not seconds (a millisecond value lands tens of thousands of years ahead).
const PAST_TOLERANCE_SECONDS = 24 * 60 * 60;
const FUTURE_LIMIT_SECONDS = 400 * 24 * 60 * 60;

/**
 * @param {object} paymentIntent  PaymentIntent as returned by stripe.paymentIntents.retrieve
 * @param {{ nowMs?: number }} [options]
 * @returns {{ captureBefore: string | null, reason: string | null }}
 *   captureBefore: ISO-8601 UTC timestamp, or null;
 *   reason: null when found, otherwise a short code safe to log.
 */
export function readCaptureBefore(paymentIntent, { nowMs = Date.now() } = {}) {
  try {
    return read(paymentIntent, nowMs);
  } catch {
    // An unexpected object shape must never block recording a valid authorization.
    return { captureBefore: null, reason: 'unreadable' };
  }
}

function read(paymentIntent, nowMs) {
  const charge = paymentIntent?.latest_charge;
  // Unexpanded, latest_charge is a string id (or null before any charge exists).
  if (!charge || typeof charge !== 'object') return { captureBefore: null, reason: 'charge_not_expanded' };

  const card = charge.payment_method_details?.card;
  if (!card || typeof card !== 'object') return { captureBefore: null, reason: 'no_card_details' };

  const raw = card.capture_before;
  if (raw === undefined || raw === null) return { captureBefore: null, reason: 'not_provided' };
  // Stripe sends an integer number of seconds. Strings, fractions, NaN, Infinity, 0 and
  // negatives are not accepted (no guessing at what a malformed value meant).
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) {
    return { captureBefore: null, reason: 'invalid_value' };
  }

  const nowSeconds = Math.floor(nowMs / 1000);
  if (raw < nowSeconds - PAST_TOLERANCE_SECONDS || raw > nowSeconds + FUTURE_LIMIT_SECONDS) {
    return { captureBefore: null, reason: 'out_of_range' };
  }

  return { captureBefore: new Date(raw * 1000).toISOString(), reason: null };
}
