// Pricing integrity and Gold-only eligibility, end to end through the real
// routes: the HubSpot pricing sync, then the booking lookups, package
// selection, booking details and checkout. The database is in memory, Stripe
// is simulated (no session, hold or charge is created anywhere), HubSpot and
// email calls are recorded no-ops, and nothing external is contacted.
import { test, describe, mock, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createMemorySupabase } from './helpers/memorySupabase.js';
import { cancellationHubspotStubs } from './helpers/cancellationFakes.js';

process.env.HUBSPOT_SYNC_WEBHOOK_SECRET = 'sync-secret-test-only';
process.env.BOOKING_LINK_SECRET = 'booking-link-secret-test-only';
delete process.env.PRICING_GOLD_ONLY_COMPLETENESS;

const db = createMemorySupabase({ unique: { booking_selections: [['reference_id']], quotes: [['reference_id']] } });

const stripeCalls = [];
const fakeStripe = {
  checkout: { sessions: { async create(params) { stripeCalls.push(params); return { id: `cs_${stripeCalls.length}`, url: 'https://checkout.invalid/x', payment_intent: null, livemode: false }; }, async expire() { return {}; }, async retrieve() { return {}; } } },
  paymentIntents: { async retrieve() { return {}; }, async cancel() { return {}; } },
};
const hs = async () => null;
const realStripeClient = await import('../utils/stripeClient.js?real-for-eligibility');
mock.module('../supabaseClient.js', { exports: { default: db.client } });
mock.module('../utils/stripeClient.js', { exports: { getStripeClient: () => fakeStripe, getStripeEnvironment: () => 'test', isAmbiguousStripeError: realStripeClient.isAmbiguousStripeError, validateStripeKeyEnvironment: realStripeClient.validateStripeKeyEnvironment } });
mock.module('../utils/hubspotTickets.js', { exports: { finalizeCaptureOutcome: hs, syncCardHoldStatusToHubspot: hs, resolveTicketId: hs, getLatestTrackingStatusFromHubspot: hs, syncBookingDetailsToHubspot: hs, syncSelectedPackageToHubspot: hs, selectLatestPropertyHistoryEntry: () => null, formatPoc: () => '', toHubspotDateMillis: () => null, ...cancellationHubspotStubs(hs) } });
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: hs } });
mock.module('../notifications/adminAlerts.js', { exports: { sendRouteChangeReviewAlert: hs, sendNewBusinessInquiryAlert: hs, sendBusinessInquiryConfirmationEmail: hs } });

const { default: hubspotSyncRouter } = await import('../routes/hubspotSyncRouter.js');
const { default: bookingRouter } = await import('../routes/bookingRouter.js');
const { generateBookingToken, verifyBookingToken } = await import('../utils/bookingLinks.js');
const { bookingTokenLimiter, bookingEmailLookupLimiter } = await import('../middleware/rateLimit.js');

const app = express();
app.use(express.json());
app.use('/book', bookingRouter);
app.use('/api/integrations', hubspotSyncRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const post = async (path, body, headers = {}) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

let clock = Date.parse('2026-12-30T10:00:00Z');
const REF = 'RA-200001';
const EMAIL = 'customer@example.com';
const FULL = { gold_package__total_price: '598.00', silver_package__total_price: '412.31', silver_package__paid_to_ra: '61.24', silver_package__paid_to_carrier: '351.07' };

function seed({ deliveryState = 'FL', pickupState = 'GA', extra = {} } = {}) {
  db.rows('quotes').push({ id: 1, reference_id: REF, customer_email: EMAIL, first_name: 'Jordan', last_name: 'Example', pickup_city: 'Atlanta', pickup_state: pickupState, delivery_city: deliveryState === 'VI' ? 'Charlotte Amalie' : 'Tampa', delivery_state: deliveryState, vehicle_year: '2020', vehicle_make: 'Toyota', vehicle_model: 'Camry', transport_type: 'Open', pricing_synced_at: null, pricing_status: null, ...extra });
}
const quote = () => db.rows('quotes')[0];
const sync = (fields, status = 'Approved', when = (clock += 60000)) =>
  post('/api/integrations/hubspot-pricing', { quote_number: REF, hs_lastmodifieddate: new Date(when).toISOString(), cd_pricing_status: status, ...fields }, { 'X-Webhook-Secret': 'sync-secret-test-only' });
const token = () => generateBookingToken(REF);
const tokenFromUrl = (url) => new URL(url).searchParams.get('token');

beforeEach(() => {
  db.reset();
  stripeCalls.length = 0;
  bookingTokenLimiter.reset();
  bookingEmailLookupLimiter.reset();
  delete process.env.PRICING_GOLD_ONLY_COMPLETENESS;
});

describe('pricing sync: approval is strict', () => {
  test('Approved with complete pricing: stored as "approved", both links returned, not Gold-only', async () => {
    seed();
    const r = await sync(FULL);
    assert.equal(r.status, 200);
    assert.equal(quote().pricing_status, 'approved');
    assert.equal(r.body.goldOnly, false);
    assert.deepEqual(r.body.eligiblePackages, ['silver', 'gold']);
    assert.match(r.body.goldBookingUrl, /\/book\/gold\?token=/);
    assert.match(r.body.silverBookingUrl, /\/book\/silver\?token=/);
    assert.equal(verifyBookingToken(tokenFromUrl(r.body.goldBookingUrl)).referenceId, REF);
  });

  test('Approved with a missing price: stored as pricing_incomplete (never the raw "Approved"), 422, no links, not bookable', async () => {
    seed();
    const r = await sync({ ...FULL, silver_package__paid_to_carrier: '' });
    assert.equal(r.status, 422);
    assert.equal(quote().pricing_status, 'pricing_incomplete');
    assert.equal(r.body.goldBookingUrl, undefined);
    const gold = await post('/book/api/lookup-by-token', { token: token(), package: 'gold' });
    assert.equal(gold.status, 409, 'Gold must not be bookable on an incomplete approval');
    // A duplicate or late run of the same sync must not hand out links either.
    const dup = await sync({ ...FULL, silver_package__paid_to_carrier: '' }, 'Approved', clock);
    assert.equal(dup.body.reason, 'stale_or_duplicate');
    assert.equal(dup.body.goldBookingUrl, undefined);
  });

  test('zero or negative prices are incomplete', async () => {
    seed();
    assert.equal((await sync({ ...FULL, gold_package__total_price: '0' })).status, 422);
    assert.equal(quote().pricing_status, 'pricing_incomplete');
    assert.equal((await sync({ ...FULL, silver_package__paid_to_ra: '-10' })).status, 422);
  });

  test('a row left with the raw "Approved" value by the old sync is not bookable and gets no links', async () => {
    seed({ extra: { pricing_status: 'Approved', pricing_synced_at: new Date(clock + 3600_000).toISOString(), gold_total_price: 598, silver_total_price: null, silver_paid_to_ra: null, silver_paid_to_carrier: null } });
    for (const pkg of ['gold', 'silver']) {
      assert.equal((await post('/book/api/lookup-by-token', { token: token(), package: pkg })).status, 409, pkg);
    }
    assert.equal((await post('/book/api/confirm-by-token', { token: token(), package: 'gold' })).status, 409);
    const dup = await sync(FULL, 'Approved', clock);
    assert.equal(dup.body.reason, 'stale_or_duplicate');
    assert.equal(dup.body.goldBookingUrl, undefined, 'the duplicate path must use the strict rule too');
    assert.equal(db.rows('booking_selections').length, 0);
  });

  test('a review status is stored as received and revokes an earlier approval', async () => {
    seed();
    await sync(FULL);
    const r = await sync({}, 'Review Required');
    assert.equal(r.status, 200);
    assert.equal(quote().pricing_status, 'Review Required');
    assert.equal((await post('/book/api/lookup-by-token', { token: token(), package: 'gold' })).status, 409);
  });

  test('mainland quote: both packages remain bookable, with the existing response fields', async () => {
    seed();
    await sync(FULL);
    const silver = await post('/book/api/lookup-by-token', { token: token(), package: 'silver' });
    assert.equal(silver.status, 200);
    assert.equal(silver.body.total, 412.31);
    assert.equal(silver.body.fee, 61.24);
    assert.equal(silver.body.carrier, 351.07);
    assert.equal(silver.body.goldOnly, false);
    assert.deepEqual(silver.body.eligiblePackages, ['silver', 'gold']);
    const gold = await post('/book/api/lookup-by-token', { token: token(), package: 'gold' });
    assert.equal(gold.status, 200);
    assert.equal(gold.body.total, 598);
    assert.equal(gold.body.carrier, 0);
    assert.equal((await post('/book/api/confirm-by-token', { token: token(), package: 'silver' })).status, 200);
  });
});

describe('U.S. Virgin Islands shipments stay in manual review (no switch lifts it)', () => {
  // USVI quoting is manual until the separate USVI automation project; the
  // detailed hold behaviour is in usviPricingHold.test.js. Gold-only rules for
  // USVI (no Silver) still apply underneath and are unit-tested in
  // utils/__tests__/quoteEligibility.test.js.
  afterEach(() => { delete process.env.USVI_PRICING_VERIFIED; delete process.env.PRICING_GOLD_ONLY_COMPLETENESS; });

  test('complete pricing: approval stored, no booking links (so no quote email), even with the old switch set', async () => {
    process.env.USVI_PRICING_VERIFIED = 'true';
    seed({ deliveryState: 'VI' });
    const r = await sync(FULL);
    assert.equal(r.status, 200);
    assert.equal(quote().pricing_status, 'approved');
    assert.equal(r.body.heldForReview, 'usvi_pricing_unverified');
    assert.equal(r.body.goldBookingUrl, undefined);
    assert.equal(r.body.silverBookingUrl, undefined);
  });

  test('neither package can be opened, selected or paid for', async () => {
    seed({ deliveryState: 'VI' });
    await sync(FULL);
    for (const pkg of ['silver', 'gold']) {
      const r = await post('/book/api/lookup-by-token', { token: token(), package: pkg });
      assert.equal(r.status, 409, pkg);
      assert.equal(r.body.usviReview, true);
      assert.equal((await post('/book/api/confirm-by-token', { token: token(), package: pkg })).status, 409);
      assert.equal((await post('/book/api/confirm', { reference: REF, email: EMAIL, package: pkg })).status, 409);
    }
    assert.equal(db.rows('booking_selections').length, 0);
    db.rows('booking_selections').push({ reference_id: REF, package: 'silver', customer_email: EMAIL });
    db.rows('booking_details').push({ reference_id: REF, status: 'ready_for_payment', pending_customer_confirmation: false });
    assert.equal((await post('/book/api/submit-details-by-token', { token: token() })).status, 409);
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token: token() })).status, 409);
    assert.equal(stripeCalls.length, 0, 'Stripe must never be reached');
  });

  test('Gold-only completeness rule OFF (default): missing Silver prices still block approval, exactly as before', async () => {
    seed({ deliveryState: 'VI' });
    const r = await sync({ gold_package__total_price: '2100.00' });
    assert.equal(r.status, 422);
    assert.equal(quote().pricing_status, 'pricing_incomplete');
  });

  test('Gold-only completeness rule ON: a Gold total alone is approved but still held; mainland still needs all four', async () => {
    process.env.PRICING_GOLD_ONLY_COMPLETENESS = 'true';
    seed({ deliveryState: 'VI' });
    const r = await sync({ gold_package__total_price: '2100.00' });
    assert.equal(r.status, 200);
    assert.equal(r.body.heldForReview, 'usvi_pricing_unverified');
    assert.equal((await post('/book/api/lookup-by-token', { token: token(), package: 'gold' })).status, 409);
    db.reset();
    seed({ deliveryState: 'FL' });
    assert.equal((await sync({ gold_package__total_price: '2100.00' })).status, 422, 'mainland quotes still need all four');
  });

  test('pickups from the U.S. Virgin Islands are held too (USVI quoting is manual)', async () => {
    seed({ deliveryState: 'FL', pickupState: 'VI' });
    const r = await sync(FULL);
    assert.equal(r.body.heldForReview, 'usvi_pricing_unverified');
    assert.equal((await post('/book/api/lookup-by-token', { token: token(), package: 'silver' })).status, 409);
  });

  test('Virginia, West Virginia and other mainland states are not mistaken for the U.S. Virgin Islands', async () => {
    for (const st of ['VA', 'WV', 'Virginia', 'West Virginia']) {
      db.reset();
      seed({ deliveryState: st });
      const r = await sync(FULL);
      assert.ok(r.body.goldBookingUrl && r.body.silverBookingUrl, st);
      assert.equal(r.body.heldForReview, undefined, st);
    }
  });
});
