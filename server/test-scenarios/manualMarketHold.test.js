// Manual-market pricing safeguard, end to end through the real routes, for
// the U.S. Virgin Islands, Puerto Rico and Hawaii (pickup or delivery) and for
// a missing or unrecognized state: pricing sync → confirmation screen status →
// booking routes (including booking links issued earlier) → checkout, plus
// confirmed bookings, analytics and unchanged mainland booking.
// The in-memory database returns only the selected columns (projectSelect),
// so a route that forgets to read a state column fails here.
// Stripe, HubSpot and email are stubbed; nothing external is contacted.
import { test, describe, mock, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createMemorySupabase } from './helpers/memorySupabase.js';
import { cancellationHubspotStubs } from './helpers/cancellationFakes.js';

process.env.HUBSPOT_SYNC_WEBHOOK_SECRET = 'sync-secret-test-only';
process.env.BOOKING_LINK_SECRET = 'booking-link-secret-test-only';

const db = createMemorySupabase({ unique: { booking_selections: [['reference_id']], quotes: [['reference_id']] }, projectSelect: true });
const stripeCalls = [];
const fakeStripe = {
  checkout: { sessions: { async create(params) { stripeCalls.push(params); return { id: `cs_${stripeCalls.length}`, url: 'https://checkout.invalid/x', payment_intent: null, livemode: false }; }, async expire() { return {}; }, async retrieve() { return {}; } } },
  paymentIntents: { async retrieve() { return {}; }, async cancel() { return {}; } },
  webhooks: { constructEvent: (b) => JSON.parse(b.toString()) },
};
const hs = async () => null;
const realStripeClient = await import('../utils/stripeClient.js?real-for-market-hold');
mock.module('../supabaseClient.js', { exports: { default: db.client } });
mock.module('../utils/stripeClient.js', { exports: { getStripeClient: () => fakeStripe, getStripeEnvironment: () => 'test', isAmbiguousStripeError: realStripeClient.isAmbiguousStripeError, validateStripeKeyEnvironment: realStripeClient.validateStripeKeyEnvironment } });
mock.module('../utils/hubspotTickets.js', { exports: { finalizeCaptureOutcome: hs, syncCardHoldStatusToHubspot: hs, resolveTicketId: hs, getLatestTrackingStatusFromHubspot: hs, syncBookingDetailsToHubspot: hs, syncSelectedPackageToHubspot: hs, selectLatestPropertyHistoryEntry: () => null, formatPoc: () => '', toHubspotDateMillis: () => null, ...cancellationHubspotStubs(hs) } });
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: hs } });
mock.module('../notifications/adminAlerts.js', { exports: { sendRouteChangeReviewAlert: hs, sendNewBusinessInquiryAlert: hs, sendBusinessInquiryConfirmationEmail: hs } });

const { default: hubspotSyncRouter } = await import('../routes/hubspotSyncRouter.js');
const { default: bookingRouter } = await import('../routes/bookingRouter.js');
const { default: quoteStatusRouter } = await import('../routes/quoteStatusRouter.js');
const { getCurrentExpectedAmountCents } = await import('../routes/stripeWebhookRouter.js');
const { generateBookingToken } = await import('../utils/bookingLinks.js');
const { generateStatusToken } = await import('../utils/quoteStatusToken.js');
const { bookingTokenLimiter, bookingEmailLookupLimiter, quoteStatusLimiter } = await import('../middleware/rateLimit.js');
const { flushJourneyEvents, journeyIdFor } = await import('../utils/journeyEvents.js');
const { computeJourneyMetrics } = await import('../utils/journeyMetrics.js');

const app = express();
app.use(express.json());
app.use('/book', bookingRouter);
app.use('/api/integrations', hubspotSyncRouter);
app.use('/api/quote-status', quoteStatusRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const post = async (path, body, headers = {}) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
let clock = Date.parse('2026-12-31T02:00:00Z');
const REF = 'RA-710001';
const EMAIL = 'customer@example.com';
// HubSpot calculated prices, as an Approved sync would send them.
const FULL = { gold_package__total_price: '1347.01', silver_package__total_price: '1053.61', silver_package__paid_to_ra: '103.61', silver_package__paid_to_carrier: '950.00' };
const seed = (pickupState, deliveryState) =>
  db.rows('quotes').push({ id: 1, reference_id: REF, customer_email: EMAIL, pickup_city: 'Origin', pickup_state: pickupState, delivery_city: 'Destination', delivery_state: deliveryState, vehicle_year: '2020', vehicle_make: 'Toyota', vehicle_model: 'Camry', transport_type: 'Open', quote_status: 'New', pricing_synced_at: null, pricing_status: null });
const quote = () => db.rows('quotes')[0];
const syncAt = (when, fields = FULL, status = 'Approved') =>
  post('/api/integrations/hubspot-pricing', { quote_number: REF, hs_lastmodifieddate: new Date(when).toISOString(), cd_pricing_status: status, ...fields }, { 'X-Webhook-Secret': 'sync-secret-test-only' });
const sync = (fields, status) => syncAt((clock += 60000), fields, status);
const token = () => generateBookingToken(REF); // a link issued earlier, as in an older email
const statusOf = () => post('/api/quote-status', { statusToken: generateStatusToken(REF) });
const USVI_TEXT = /U\.S\. Virgin Islands/;
const REVIEW_TEXT = /requires review/;

beforeEach(() => {
  db.reset();
  stripeCalls.length = 0;
  for (const l of [bookingTokenLimiter, bookingEmailLookupLimiter, quoteStatusLimiter]) l.reset();
});

// [label, pickup, delivery, expected heldForReview]
const HELD_ROUTES = [
  ['mainland → USVI (code)', 'GA', 'VI', 'usvi_pricing_unverified'],
  ['mainland → USVI (full name)', 'Georgia', 'U.S. Virgin Islands', 'usvi_pricing_unverified'],
  ['mainland → Puerto Rico (code)', 'FL', 'PR', 'puerto_rico_pricing_unverified'],
  ['mainland → Puerto Rico (full name, odd spacing and case)', 'FL', '  PUERTO   rico ', 'puerto_rico_pricing_unverified'],
  ['mainland → Hawaii (code)', 'CA', 'HI', 'hawaii_pricing_unverified'],
  ['mainland → Hawaii (full name)', 'CA', 'hawaii', 'hawaii_pricing_unverified'],
  ['USVI → mainland', 'VI', 'FL', 'usvi_pricing_unverified'],
  ['Puerto Rico → mainland', 'Puerto Rico', 'FL', 'puerto_rico_pricing_unverified'],
  ['Hawaii → mainland', 'HI', 'CA', 'hawaii_pricing_unverified'],
  ['Puerto Rico → USVI', 'PR', 'VI', 'usvi_pricing_unverified'],
  ['Hawaii → Puerto Rico', 'HI', 'PR', 'puerto_rico_pricing_unverified'],
  ['missing delivery state', 'GA', null, 'location_unrecognized'],
  ['blank pickup state', '   ', 'FL', 'location_unrecognized'],
  ['unrecognized state (Guam)', 'GA', 'GU', 'location_unrecognized'],
  ['partial name ("Virgin")', 'GA', 'Virgin', 'location_unrecognized'],
  ['invalid code', 'XX', 'FL', 'location_unrecognized'],
];

describe('held routes: Approved with HubSpot prices, still manual review everywhere', () => {
  for (const [label, pickup, delivery, held] of HELD_ROUTES) {
    test(label, async () => {
      seed(pickup, delivery);
      const r = await sync(FULL);
      assert.equal(r.status, 200);
      assert.equal(r.body.heldForReview, held);
      assert.equal(r.body.goldBookingUrl, undefined, 'no booking link for the quote email');
      assert.equal(r.body.silverBookingUrl, undefined);
      assert.equal(quote().pricing_status, 'approved', 'HubSpot approval stored as received');
      assert.equal(quote().gold_total_price, 1347.01, 'stored prices are not changed');
      assert.deepEqual([quote().pickup_state, quote().delivery_state], [pickup, delivery], 'the actual locations are kept');

      // A repeated (duplicate) sync gives no links either.
      const dup = await syncAt(clock, FULL);
      assert.equal(dup.body.goldBookingUrl, undefined);

      // Confirmation screen: the existing manual-review state, no prices or comparison.
      const s = (await statusOf()).body;
      assert.equal(s.state, 'review');
      assert.equal(s.options, undefined);
      assert.equal(JSON.stringify(s).includes('1347'), false);
      assert.equal(JSON.stringify(s).includes('1053'), false);

      // Booking links issued earlier and direct API calls: nothing opens, selects or pays.
      const usvi = held === 'usvi_pricing_unverified';
      for (const pkg of ['silver', 'gold']) {
        const lookup = await post('/book/api/lookup-by-token', { token: token(), package: pkg });
        assert.equal(lookup.status, 409, pkg);
        assert.equal(lookup.body.total, undefined);
        assert.match(lookup.body.error, usvi ? USVI_TEXT : REVIEW_TEXT, 'existing review messaging');
        if (!usvi) assert.doesNotMatch(lookup.body.error, USVI_TEXT);
        assert.equal((await post('/book/api/lookup', { reference: REF, email: EMAIL, package: pkg })).status, 409);
        assert.equal((await post('/book/api/confirm-by-token', { token: token(), package: pkg })).status, 409);
        assert.equal((await post('/book/api/confirm', { reference: REF, email: EMAIL, package: pkg })).status, 409);
      }
      assert.equal(db.rows('booking_selections').length, 0, 'no selection recorded');
      // Even with a selection and details made before the hold.
      db.rows('booking_selections').push({ reference_id: REF, package: 'gold', customer_email: EMAIL });
      db.rows('booking_details').push({ reference_id: REF, status: 'ready_for_payment', pending_customer_confirmation: false });
      assert.equal((await post('/book/api/submit-details-by-token', { token: token() })).status, 409);
      assert.equal((await post('/book/api/create-checkout-session-by-token', { token: token(), acceptedAmountCents: 134701 })).status, 409);
      assert.equal(stripeCalls.length, 0, 'Stripe is never reached');
    });
  }
});

describe('no switch enables a market', () => {
  test('environment variables named for any market change nothing', async () => {
    const vars = ['USVI_PRICING_VERIFIED', 'PUERTO_RICO_PRICING_VERIFIED', 'HAWAII_PRICING_VERIFIED', 'PR_PRICING_VERIFIED', 'HI_PRICING_VERIFIED'];
    for (const v of vars) process.env[v] = 'true';
    try {
      for (const [pickup, delivery] of [['GA', 'VI'], ['GA', 'PR'], ['GA', 'HI']]) {
        db.reset();
        seed(pickup, delivery);
        assert.ok((await sync(FULL)).body.heldForReview, delivery);
        assert.equal((await statusOf()).body.state, 'review', delivery);
      }
    } finally {
      for (const v of vars) delete process.env[v];
    }
  });
});

describe('analytics: held quotes are manual review, outside package denominators', () => {
  test('each market and the unrecognized-location case', async () => {
    const kinds = [];
    for (const [pickup, delivery, kind] of [['GA', 'VI', 'usvi_hold'], ['GA', 'PR', 'puerto_rico_hold'], ['HI', 'CA', 'hawaii_hold'], ['GA', null, 'location_hold']]) {
      db.reset();
      seed(pickup, delivery);
      const j = journeyIdFor(REF);
      db.rows('journey_events').push({ journey_id: j, event: 'quote_submitted', occurred_at: new Date(clock).toISOString(), channel: null, package: null, device: 'desktop', detail: {}, dedupe_key: j + ':quote_submitted' });
      await sync(FULL);
      await sync(FULL); // a repeat records nothing new
      await flushJourneyEvents();
      const events = db.rows('journey_events');
      assert.deepEqual(events.map((e) => e.event).sort(), ['pricing_review', 'quote_submitted'], delivery);
      kinds.push(events.find((e) => e.event === 'pricing_review').detail.kind);
      const m = computeJourneyMetrics(events, { from: new Date(clock - 86_400_000), to: new Date(clock + 86_400_000), now: new Date(clock + 3_600_000), observationDays: 7, payments: [] });
      assert.equal(m.totals.pricingApproved, 0);
      assert.equal(m.totals.manualReview, 1);
      assert.equal(m.packages.gold.eligibleQuotes, 0);
      assert.equal(m.packages.silver.eligibleQuotes, 0);
    }
    assert.deepEqual(kinds, ['usvi_hold', 'puerto_rico_hold', 'hawaii_hold', 'location_hold']);
  });
});

describe('bookings confirmed before the hold (Puerto Rico and Hawaii)', () => {
  const confirmed = ({ pkg, authStatus = 'expired', accepted, details = {} }) => {
    db.rows('booking_selections').push({ reference_id: REF, package: pkg, customer_email: EMAIL });
    db.rows('booking_details').push({ reference_id: REF, status: 'ready_for_payment', pending_customer_confirmation: false, customer_confirmed_at: null, ...details });
    db.rows('payment_authorizations').push({ id: 1, reference_id: REF, package: pkg, status: authStatus, amount_cents: accepted, authorized_at: '2026-12-20T12:00:00Z', created_at: '2026-12-20T11:59:00Z' });
  };

  test('still viewable; the screen shows the confirmed booking; webhook amount check unchanged', async () => {
    seed('GA', 'PR');
    await sync(FULL);
    confirmed({ pkg: 'silver', authStatus: 'authorized', accepted: 10361 });
    db.rows('booking_details')[0].status = 'payment_authorized';
    assert.equal((await post('/book/api/lookup-by-token', { token: token(), package: 'silver' })).status, 200);
    assert.equal((await post('/book/api/lookup-by-token', { token: token(), package: 'gold' })).status, 409, 'only their own package');
    const s = (await statusOf()).body;
    assert.equal(s.state, 'booked');
    assert.equal(s.bookingConfirmed, true);
    assert.equal(await getCurrentExpectedAmountCents(REF), 10361);
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token: token() })).status, 409, 'active hold: no second authorization');
    assert.equal(stripeCalls.length, 0);
  });

  test('Gold renewal: only at the accepted amount, never the current stored price', async () => {
    seed('HI', 'CA');
    await sync(FULL);
    quote().gold_total_price = 2999.99;
    confirmed({ pkg: 'gold', accepted: 134701 });
    const r = await post('/book/api/create-checkout-session-by-token', { token: token(), acceptedAmountCents: 134701 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(stripeCalls[0].line_items[0].price_data.unit_amount, 134701);
    assert.equal(stripeCalls[0].payment_intent_data.capture_method, 'manual');
  });

  test('Silver renewal: allowed when the amount is unchanged, refused when it would change', async () => {
    seed('GA', 'HI');
    await sync(FULL);
    confirmed({ pkg: 'silver', accepted: 10361 });
    const same = await post('/book/api/create-checkout-session-by-token', { token: token(), acceptedAmountCents: 10361 });
    assert.equal(same.status, 200, JSON.stringify(same.body));
    assert.equal(stripeCalls[0].line_items[0].price_data.unit_amount, 10361);

    db.reset(); stripeCalls.length = 0;
    seed('GA', 'HI');
    await sync(FULL);
    quote().silver_paid_to_ra = 150; // a changed, unverified amount
    confirmed({ pkg: 'silver', accepted: 10361 });
    const changed = await post('/book/api/create-checkout-session-by-token', { token: token(), acceptedAmountCents: 15000 });
    assert.equal(changed.status, 409);
    assert.equal(stripeCalls.length, 0);
  });

  test('renewal refused with a booking revision pending', async () => {
    seed('GA', 'PR');
    await sync(FULL);
    confirmed({ pkg: 'gold', accepted: 134701, details: { pending_customer_confirmation: true } });
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token: token(), acceptedAmountCents: 134701 })).status, 409);
    assert.equal(stripeCalls.length, 0);
  });
});

describe('eligible mainland quotes are unchanged', () => {
  for (const [pickup, delivery] of [['GA', 'FL'], ['Georgia', 'florida'], [' ny ', 'CA'], ['AK', 'WA'], ['DC', 'VA'], ['WV', 'Virginia']]) {
    test(`${pickup.trim()} → ${delivery}: both links, both prices on screen, Silver and Gold book and reach checkout`, async () => {
      seed(pickup, delivery);
      const r = await sync(FULL);
      assert.ok(r.body.goldBookingUrl && r.body.silverBookingUrl);
      assert.equal(r.body.heldForReview, undefined);
      const s = (await statusOf()).body;
      assert.equal(s.state, 'approved');
      assert.deepEqual(s.options.map((o) => [o.package, o.total]), [['silver', 1053.61], ['gold', 1347.01]]);
      assert.equal(s.options[0].payableToRoadAmerica, 103.61);
      assert.equal(s.options[0].payableToCarrierAtDelivery, 950);
      for (const pkg of ['silver', 'gold']) assert.equal((await post('/book/api/lookup-by-token', { token: token(), package: pkg })).status, 200, pkg);
      assert.equal((await post('/book/api/confirm-by-token', { token: token(), package: 'gold' })).status, 200);
      db.rows('booking_details').push({ reference_id: REF, status: 'ready_for_payment', pending_customer_confirmation: false });
      const checkout = await post('/book/api/create-checkout-session-by-token', { token: token(), acceptedAmountCents: 134701 });
      assert.equal(checkout.status, 200, JSON.stringify(checkout.body));
      assert.equal(stripeCalls[0].line_items[0].price_data.unit_amount, 134701);
    });
  }
});
