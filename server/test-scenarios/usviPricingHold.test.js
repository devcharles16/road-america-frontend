// Temporary USVI pricing safeguard, end to end through the real routes:
// pricing sync → confirmation screen status → booking routes (including
// booking links issued before the hold) → checkout, plus confirmed bookings,
// the Stripe webhook's amount check, mainland quotes, and lifting the hold.
// In-memory database; Stripe, HubSpot and email are stubbed; nothing external
// is contacted.
import { test, describe, mock, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createMemorySupabase } from './helpers/memorySupabase.js';
import { cancellationHubspotStubs } from './helpers/cancellationFakes.js';

process.env.HUBSPOT_SYNC_WEBHOOK_SECRET = 'sync-secret-test-only';
process.env.BOOKING_LINK_SECRET = 'booking-link-secret-test-only';
delete process.env.USVI_PRICING_VERIFIED;

const db = createMemorySupabase({ unique: { booking_selections: [['reference_id']], quotes: [['reference_id']] }, projectSelect: true });
const stripeCalls = [];
const fakeStripe = {
  checkout: { sessions: { async create(params) { stripeCalls.push(params); return { id: `cs_${stripeCalls.length}`, url: 'https://checkout.invalid/x', payment_intent: null, livemode: false }; }, async expire() { return {}; }, async retrieve() { return {}; } } },
  paymentIntents: { async retrieve() { return {}; }, async cancel() { return {}; } },
  webhooks: { constructEvent: (b) => JSON.parse(b.toString()) },
};
const hs = async () => null;
const realStripeClient = await import('../utils/stripeClient.js?real-for-usvi-hold');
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
let clock = Date.parse('2026-12-30T10:00:00Z');
const REF = 'RA-700001';
const EMAIL = 'customer@example.com';
const FULL = { gold_package__total_price: '1347.01', silver_package__total_price: '1053.61', silver_package__paid_to_ra: '103.61', silver_package__paid_to_carrier: '950.00' };
const seed = (deliveryState = 'VI', deliveryCity = 'Charlotte Amalie') =>
  db.rows('quotes').push({ id: 1, reference_id: REF, customer_email: EMAIL, pickup_city: 'Atlanta', pickup_state: 'GA', delivery_city: deliveryCity, delivery_state: deliveryState, vehicle_year: '2020', vehicle_make: 'Toyota', vehicle_model: 'Camry', transport_type: 'Open', pricing_synced_at: null, pricing_status: null });
const quote = () => db.rows('quotes')[0];
const sync = (fields, status = 'Approved') =>
  post('/api/integrations/hubspot-pricing', { quote_number: REF, hs_lastmodifieddate: new Date((clock += 60000)).toISOString(), cd_pricing_status: status, ...fields }, { 'X-Webhook-Secret': 'sync-secret-test-only' });
const token = () => generateBookingToken(REF); // a link issued before the hold, as in an earlier email
const statusOf = () => post('/api/quote-status', { statusToken: generateStatusToken(REF) });
const USVI_MESSAGE = /reviewing the price for your U\.S\. Virgin Islands shipment/;

beforeEach(() => {
  db.reset();
  stripeCalls.length = 0;
  for (const l of [bookingTokenLimiter, bookingEmailLookupLimiter, quoteStatusLimiter]) l.reset();
  delete process.env.USVI_PRICING_VERIFIED;
});

describe('USVI pricing hold (default)', () => {
  test('pricing sync: approval and prices stored exactly as received, but no booking links (so no quote email)', async () => {
    seed();
    const r = await sync(FULL);
    assert.equal(r.status, 200);
    assert.equal(r.body.heldForReview, 'usvi_pricing_unverified');
    assert.equal(r.body.goldBookingUrl, undefined);
    assert.equal(r.body.silverBookingUrl, undefined, 'the quote email enrolls only when both links are written');
    assert.equal(quote().pricing_status, 'approved', 'stored HubSpot status is not rewritten');
    assert.deepEqual([quote().gold_total_price, quote().silver_total_price], [1347.01, 1053.61], 'stored prices are not changed');
    const dup = await post('/api/integrations/hubspot-pricing', { quote_number: REF, hs_lastmodifieddate: new Date(clock).toISOString(), cd_pricing_status: 'Approved', ...FULL }, { 'X-Webhook-Secret': 'sync-secret-test-only' });
    assert.equal(dup.body.goldBookingUrl, undefined, 'a duplicate run gives no links either');
  });

  test('confirmation screen: manual review, no prices', async () => {
    seed();
    await sync(FULL);
    const r = await statusOf();
    assert.equal(r.body.state, 'review');
    assert.equal(r.body.options, undefined);
    assert.equal(JSON.stringify(r.body).includes('1347'), false);
  });

  test('previously issued booking links: no price shown, no selection, no details, no payment', async () => {
    seed();
    await sync(FULL);
    for (const pkg of ['gold', 'silver']) {
      const r = await post('/book/api/lookup-by-token', { token: token(), package: pkg });
      assert.equal(r.status, 409, pkg);
      assert.match(r.body.error, USVI_MESSAGE);
      assert.equal(r.body.usviReview, true);
      assert.equal(r.body.total, undefined);
    }
    assert.match((await post('/book/api/lookup', { reference: REF, email: EMAIL, package: 'gold' })).body.error, USVI_MESSAGE);
    assert.equal((await post('/book/api/confirm-by-token', { token: token(), package: 'gold' })).status, 409);
    assert.equal((await post('/book/api/confirm', { reference: REF, email: EMAIL, package: 'gold' })).status, 409);
    assert.equal(db.rows('booking_selections').length, 0);
    // A selection and details made before the hold still cannot proceed.
    db.rows('booking_selections').push({ reference_id: REF, package: 'gold', customer_email: EMAIL });
    db.rows('booking_details').push({ reference_id: REF, status: 'ready_for_payment', pending_customer_confirmation: false });
    assert.match((await post('/book/api/submit-details-by-token', { token: token() })).body.error, USVI_MESSAGE);
    const checkout = await post('/book/api/create-checkout-session-by-token', { token: token() });
    assert.equal(checkout.status, 409);
    assert.match(checkout.body.error, USVI_MESSAGE);
    assert.equal(stripeCalls.length, 0, 'Stripe is never reached');
  });

  test('a booking confirmed before the hold: still viewable, still processed; no new authorization', async () => {
    seed();
    await sync(FULL);
    db.rows('booking_selections').push({ reference_id: REF, package: 'gold', customer_email: EMAIL });
    db.rows('booking_details').push({ reference_id: REF, status: 'payment_authorized', pending_customer_confirmation: false });
    db.rows('payment_authorizations').push({ id: 1, reference_id: REF, package: 'gold', status: 'authorized', amount_cents: 134701, authorized_at: '2026-12-29T12:00:00Z', created_at: '2026-12-29T11:59:00Z' });
    const view = await post('/book/api/lookup-by-token', { token: token(), package: 'gold' });
    assert.equal(view.status, 200, 'the customer can still see their confirmed booking');
    assert.equal((await post('/book/api/lookup-by-token', { token: token(), package: 'silver' })).status, 409, 'only their own package');
    const status = (await statusOf()).body;
    assert.equal(status.state, 'booked');
    assert.equal(status.bookingConfirmed, true);
    assert.equal(new URL(status.viewUrl).pathname, '/book/gold');
    // The Stripe webhook's amount check (legitimate processing of an existing hold) is unchanged.
    assert.equal(await getCurrentExpectedAmountCents(REF), 134701);
    // A new or renewed authorization is refused while the price is unverified.
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token: token() })).status, 409);
    assert.equal(stripeCalls.length, 0);
  });

  test('analytics: a held USVI quote is reported as manual review, not as an approved, bookable quote', async () => {
    seed();
    const j = journeyIdFor(REF);
    db.rows('journey_events').push({ journey_id: j, event: 'quote_submitted', occurred_at: new Date(clock).toISOString(), channel: null, package: null, device: 'mobile', detail: {}, dedupe_key: j + ':quote_submitted' });
    await sync(FULL);
    await flushJourneyEvents();
    const events = db.rows('journey_events');
    assert.deepEqual(events.map((e) => e.event).sort(), ['pricing_review', 'quote_submitted']);
    assert.equal(events.find((e) => e.event === 'pricing_review').detail.kind, 'usvi_hold');
    const m = computeJourneyMetrics(events, { from: new Date(clock - 86_400_000), to: new Date(clock + 86_400_000), now: new Date(clock + 3_600_000), observationDays: 7, payments: [] });
    assert.equal(m.totals.pricingApproved, 0);
    assert.equal(m.totals.manualReview, 1);
    assert.equal(m.outcomes.find((o) => o.key === 'manual_review').count, 1);
    assert.equal(m.packages.gold.eligibleQuotes, 0, 'not counted as eligible for Gold');
  });

  test('mainland quotes are unaffected', async () => {
    seed('FL', 'Tampa');
    const r = await sync(FULL);
    assert.ok(r.body.goldBookingUrl && r.body.silverBookingUrl);
    assert.equal(r.body.heldForReview, undefined);
    assert.equal((await statusOf()).body.state, 'approved');
    assert.equal((await post('/book/api/lookup-by-token', { token: token(), package: 'silver' })).status, 200);
  });

  test('pickups from the U.S. Virgin Islands to the mainland are held too (USVI quoting is manual)', async () => {
    seed('FL', 'Tampa');
    quote().pickup_state = 'VI';
    const r = await sync(FULL);
    assert.equal(r.body.goldBookingUrl, undefined);
    assert.equal(r.body.heldForReview, 'usvi_pricing_unverified');
    assert.equal((await statusOf()).body.state, 'review');
  });

  test('a delivery state stored as "U.S. Virgin Islands" (not the code) is held the same way', async () => {
    seed('U.S. Virgin Islands', 'Christiansted');
    assert.equal((await sync(FULL)).body.heldForReview, 'usvi_pricing_unverified');
    assert.equal((await post('/book/api/lookup-by-token', { token: token(), package: 'gold' })).status, 409);
  });
});

describe('no switch lifts the hold (historical USVI prices never become bookable at once)', () => {
  test('USVI_PRICING_VERIFIED=true changes nothing: still review, no links, no booking', async () => {
    seed();
    await sync(FULL);
    process.env.USVI_PRICING_VERIFIED = 'true';
    assert.equal((await statusOf()).body.state, 'review');
    assert.equal((await post('/book/api/lookup-by-token', { token: token(), package: 'gold' })).status, 409);
    assert.equal((await sync(FULL)).body.goldBookingUrl, undefined);
    assert.equal(stripeCalls.length, 0);
  });
});

describe('renewing the authorization of a Gold booking confirmed before the hold', () => {
  // The earlier authorization ended (expired or released) and the booking is back to "ready for payment".
  const confirmedGold = ({ authStatus = 'expired', details = {}, pkg = 'gold', accepted = 134701 } = {}) => {
    db.rows('booking_selections').push({ reference_id: REF, package: pkg, customer_email: EMAIL });
    db.rows('booking_details').push({ reference_id: REF, status: 'ready_for_payment', pending_customer_confirmation: false, customer_confirmed_at: null, ...details });
    db.rows('payment_authorizations').push({ id: 1, reference_id: REF, package: pkg, status: authStatus, amount_cents: accepted, authorized_at: '2026-12-20T12:00:00Z', created_at: '2026-12-20T11:59:00Z' });
  };

  test('allowed, at exactly the amount accepted earlier, never the current stored price', async () => {
    seed();
    await sync(FULL);
    quote().gold_total_price = 2999.99; // a later, unverified stored price
    confirmedGold();
    const view = await post('/book/api/lookup-by-token', { token: token(), package: 'gold' });
    assert.equal(view.status, 200);
    assert.equal(view.body.total, 1347.01, 'the booking page shows the accepted amount');
    assert.equal(view.body.renewal.amountChanged, false);
    const r = await post('/book/api/create-checkout-session-by-token', { token: token(), acceptedAmountCents: 134701 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(stripeCalls.length, 1);
    assert.equal(stripeCalls[0].line_items[0].price_data.unit_amount, 134701);
    assert.equal(stripeCalls[0].payment_intent_data.capture_method, 'manual', 'an authorization, never a charge');
    assert.equal(await getCurrentExpectedAmountCents(REF), 134701, 'the webhook expects the same accepted amount');
  });

  test('refused while the earlier authorization is still active', async () => {
    seed(); await sync(FULL); confirmedGold({ authStatus: 'authorized' });
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token: token() })).status, 409);
    assert.equal(stripeCalls.length, 0);
  });

  test('refused when a booking revision is pending or was accepted after that authorization (staff handle it)', async () => {
    for (const details of [{ pending_customer_confirmation: true }, { customer_confirmed_at: '2026-12-25T00:00:00Z' }]) {
      db.reset(); stripeCalls.length = 0;
      seed(); await sync(FULL); confirmedGold({ details });
      const r = await post('/book/api/create-checkout-session-by-token', { token: token() });
      assert.equal(r.status, 409, JSON.stringify(details));
      assert.equal(stripeCalls.length, 0);
    }
  });

  test('refused for a Silver booking, for a booking never authorized, and for a canceled booking', async () => {
    seed(); await sync(FULL); confirmedGold({ pkg: 'silver' });
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token: token() })).status, 409);

    db.reset(); seed(); await sync(FULL);
    db.rows('booking_selections').push({ reference_id: REF, package: 'gold', customer_email: EMAIL });
    db.rows('booking_details').push({ reference_id: REF, status: 'ready_for_payment', pending_customer_confirmation: false });
    db.rows('payment_authorizations').push({ id: 1, reference_id: REF, package: 'gold', status: 'expired', amount_cents: 134701, authorized_at: null, created_at: '2026-12-20T11:59:00Z' });
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token: token() })).status, 409, 'a session that was never authorized is not a confirmed booking');

    db.reset(); seed(); await sync(FULL); confirmedGold();
    db.rows('booking_cancellations').push({ reference_id: REF, cancellation_status: 'in_progress' });
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token: token() })).status, 409);
    assert.equal(stripeCalls.length, 0);
  });

  test('details cannot be changed while held (a change could reprice the booking)', async () => {
    seed(); await sync(FULL); confirmedGold();
    assert.equal((await post('/book/api/submit-details-by-token', { token: token() })).status, 409);
  });
});
