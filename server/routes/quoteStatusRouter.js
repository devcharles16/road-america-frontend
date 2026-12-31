// POST /api/quote-status  { statusToken }
//
// What the quote confirmation screen shows while the customer waits. Read
// only: it never prices, approves, emails, creates a ticket or books
// anything, so polling it (or closing the screen) cannot affect the quote's
// processing or its emails.
//
// Authorization: the short-lived status token issued by POST /api/quotes to
// the browser that submitted the quote (utils/quoteStatusToken.js). A quote
// reference alone is never accepted.
//
// Prices are returned only when the quote is approved with complete pricing
// (utils/quoteEligibility.js, the same rule as the booking routes), only for
// eligible packages, and only as the stored values the quote email uses.
// Nothing is recalculated. Internal fields (carrier pay, market price,
// mileage, broker fee, margins, database ids) are never read or returned.
import express from 'express';
import supabase from '../supabaseClient.js';
import { verifyStatusToken, confirmationPricesDisabled } from '../utils/quoteStatusToken.js';
import { generateBookingUrls } from '../utils/bookingLinks.js';
import { eligiblePackages, isApprovedPricingStatus, isGoldOnlyDelivery, positiveAmount, pricingHeld } from '../utils/quoteEligibility.js';
import { quoteStatusLimiter } from '../middleware/rateLimit.js';
import { usviRoute } from '../utils/usviDestinations.js';
import { recordJourneyEvent } from '../utils/journeyEvents.js';

const router = express.Router();

// Only the columns the screen needs; never select('*').
const QUOTE_COLUMNS =
  'reference_id, vehicle_year, vehicle_make, vehicle_model, pickup_city, pickup_state, delivery_city, delivery_state, transport_type, quote_status, pricing_status, gold_total_price, silver_total_price, silver_paid_to_ra, silver_paid_to_carrier';

// Staff-set quote statuses that end the online journey.
const BOOKED_QUOTE_STATUSES = new Set(['converted']);
const CLOSED_QUOTE_STATUSES = new Set(['closed - not converted', 'expired', 'canceled', 'cancelled']);
// payment_authorizations statuses meaning a card hold is in place or was collected.
const AUTHORIZED_STATUSES = new Set(['authorized', 'capturing', 'captured', 'capture_uncertain']);

const place = (city, state) => [city, state].filter(Boolean).join(', ');
const lower = (v) => String(v ?? '').trim().toLowerCase();

/** Adds the website channel marker to a booking link (analytics only; the token is unchanged). */
export function withWebSource(url) {
  const u = new URL(url);
  u.searchParams.set('src', 'web');
  return u.toString();
}

function summaryOf(q) {
  return {
    reference: q.reference_id,
    vehicle: [q.vehicle_year, q.vehicle_make, q.vehicle_model].filter(Boolean).join(' ') || null,
    pickup: place(q.pickup_city, q.pickup_state) || null,
    delivery: place(q.delivery_city, q.delivery_state) || null,
    transportType: q.transport_type || null,
    // U.S. Virgin Islands deliveries: inland transport, ocean freight and the
    // arrival port, only when the island is identified from its USPS place name.
    usvi: usviRoute({ deliveryCity: q.delivery_city, deliveryState: q.delivery_state }),
  };
}

/**
 * The confirmation screen's state for one quote. Pure; exported for tests.
 *   state: 'in_progress' | 'approved' | 'review' | 'booked' | 'expired'
 */
export function buildQuoteStatus({ quote, selection = null, authorization = null, cancellation = null, bookingUrls = null }) {
  const summary = summaryOf(quote);
  const quoteStatus = lower(quote.quote_status);
  const eligible = eligiblePackages(quote);
  const goldOnly = isGoldOnlyDelivery(quote.delivery_state);

  if (cancellation) return { state: 'expired', reason: 'canceled', ...summary };
  if (CLOSED_QUOTE_STATUSES.has(quoteStatus)) return { state: 'expired', reason: 'closed', ...summary };

  const authorized = AUTHORIZED_STATUSES.has(lower(authorization?.status));
  const converted = BOOKED_QUOTE_STATUSES.has(quoteStatus);
  if (selection || authorized || converted) {
    const pkg = selection?.package || null;
    // Confirmed once the payment is authorized (or staff converted the quote);
    // otherwise the booking is still in progress.
    const bookingConfirmed = authorized || converted;
    // A booking confirmed before the manual-market pricing hold stays viewable
    // (the booking page allows it); nothing on hold can be continued or paid.
    const heldConfirmedView = authorized && pkg && isApprovedPricingStatus(quote.pricing_status) && pricingHeld(quote);
    const link = pkg && (eligible.includes(pkg) || heldConfirmedView) && bookingUrls
      ? withWebSource(pkg === 'gold' ? bookingUrls.goldBookingUrl : bookingUrls.silverBookingUrl)
      : null;
    return {
      state: 'booked', ...summary, bookedPackage: pkg, paymentAuthorized: authorized, bookingConfirmed,
      // Continue an unfinished booking, or view a confirmed one; null when the
      // booking page could not show it (for example, the package is no longer eligible).
      continueUrl: bookingConfirmed ? null : link,
      viewUrl: bookingConfirmed ? link : null,
    };
  }

  if (eligible.length > 0 && bookingUrls) {
    const options = eligible.map((pkg) => {
      if (pkg === 'silver') {
        return {
          package: 'silver',
          total: positiveAmount(quote.silver_total_price),
          payableToRoadAmerica: positiveAmount(quote.silver_paid_to_ra),
          payableToCarrierAtDelivery: positiveAmount(quote.silver_paid_to_carrier),
          bookingUrl: withWebSource(bookingUrls.silverBookingUrl),
        };
      }
      const gold = positiveAmount(quote.gold_total_price);
      // USVI (Gold only): one total price, no payment breakdown (owner requirement).
      if (goldOnly) return { package: 'gold', total: gold, bookingUrl: withWebSource(bookingUrls.goldBookingUrl) };
      return { package: 'gold', total: gold, payableToRoadAmerica: gold, payableToCarrierAtDelivery: 0, bookingUrl: withWebSource(bookingUrls.goldBookingUrl) };
    });
    return { state: 'approved', ...summary, goldOnly, options };
  }

  if (quote.pricing_status) return { state: 'review', ...summary };
  return { state: 'in_progress', ...summary };
}

async function maybeOne(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data || null;
}

router.post('/', quoteStatusLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  let ref = null;
  // Rollback switch: open screens fall back to "we'll email your quote".
  if (confirmationPricesDisabled()) return res.status(503).json({ state: 'error' });
  try {
    const result = verifyStatusToken(req.body?.statusToken);
    if (!result.valid) {
      return res.status(401).json({ state: result.reason === 'expired' ? 'expired' : 'invalid', reason: result.reason === 'expired' ? 'token_expired' : 'invalid' });
    }
    ref = result.referenceId;

    const quote = await maybeOne(supabase.from('quotes').select(QUOTE_COLUMNS).eq('reference_id', ref).maybeSingle());
    if (!quote) return res.status(404).json({ state: 'invalid', reason: 'not_found' });

    // Booking-related reads only once the quote could have been booked.
    let selection = null;
    let authorization = null;
    let cancellation = null;
    if (quote.pricing_status) {
      [selection, authorization, cancellation] = await Promise.all([
        maybeOne(supabase.from('booking_selections').select('package').eq('reference_id', ref).maybeSingle()),
        maybeOne(supabase.from('payment_authorizations').select('status').eq('reference_id', ref).order('created_at', { ascending: false }).limit(1).maybeSingle()),
        maybeOne(supabase.from('booking_cancellations').select('reference_id').eq('reference_id', ref).maybeSingle()),
      ]);
    }

    const held = isApprovedPricingStatus(quote.pricing_status) && pricingHeld(quote);
    const bookingUrls = eligiblePackages(quote).length > 0 || (held && selection) ? generateBookingUrls(ref) : null;
    return res.json(buildQuoteStatus({ quote, selection, authorization, cancellation, bookingUrls }));
  } catch (err) {
    console.error('Quote status error', err?.message || err);
    // Technical-failure analytics, at most once a minute per quote.
    if (ref) void recordJourneyEvent(ref, 'status_error', { dedupeSuffix: String(Math.floor(Date.now() / 60000)) });
    return res.status(503).json({ state: 'error' });
  }
});

export default router;
