// Quote confirmation-screen status, end to end through the real routes:
// POST /api/quotes (issues the status token) → POST /api/quote-status while
// the HubSpot pricing sync moves the quote through its states → the booking
// links it returns work in the real booking routes. In-memory database; Google
// reCAPTCHA, Stripe, HubSpot and email are stubbed; nothing external is contacted.
import { test, describe, mock, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createMemorySupabase } from './helpers/memorySupabase.js';
import { cancellationHubspotStubs } from './helpers/cancellationFakes.js';

process.env.HUBSPOT_SYNC_WEBHOOK_SECRET = 'sync-secret-test-only';
process.env.BOOKING_LINK_SECRET = 'booking-link-secret-test-only';
process.env.RECAPTCHA_SECRET_KEY = 'recaptcha-test-only';

const db = createMemorySupabase({ unique: { booking_selections: [['reference_id']], quotes: [['reference_id']] } });
let nextRef = 300000;
let failQuoteReads = false;
const realFrom = db.client.from;
db.client.from = (table) => {
  if (failQuoteReads && table === 'quotes') {
    const b = { select: () => b, eq: () => b, maybeSingle: () => b, then: (res) => Promise.resolve({ data: null, error: { message: 'connection reset' } }).then(res) };
    return b;
  }
  const q = realFrom(table);
  if (table !== 'quotes') return q;
  // The real table assigns reference_id with a database default.
  const insert = q.insert;
  q.insert = (p) => insert({ reference_id: `RA-${++nextRef}`, ...p });
  return q;
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (String(url).startsWith('https://www.google.com/recaptcha/')) {
    return new Response(JSON.stringify({ success: true, score: 0.9, action: 'submit_quote' }), { status: 200 });
  }
  return realFetch(url, opts);
};

const hs = async () => null;
const fakeStripe = { checkout: { sessions: { async create() { throw new Error('not used'); } } }, paymentIntents: {} };
const realStripeClient = await import('../utils/stripeClient.js?real-for-quote-status');
mock.module('../supabaseClient.js', { exports: { default: db.client } });
mock.module('../utils/stripeClient.js', { exports: { getStripeClient: () => fakeStripe, getStripeEnvironment: () => 'test', isAmbiguousStripeError: realStripeClient.isAmbiguousStripeError, validateStripeKeyEnvironment: realStripeClient.validateStripeKeyEnvironment } });
mock.module('../utils/hubspotTickets.js', { exports: { finalizeCaptureOutcome: hs, syncCardHoldStatusToHubspot: hs, resolveTicketId: hs, getLatestTrackingStatusFromHubspot: hs, syncBookingDetailsToHubspot: hs, syncSelectedPackageToHubspot: hs, selectLatestPropertyHistoryEntry: () => null, formatPoc: () => '', toHubspotDateMillis: () => null, ...cancellationHubspotStubs(hs) } });
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: hs } });
mock.module('../notifications/adminAlerts.js', { exports: { sendRouteChangeReviewAlert: hs, sendNewBusinessInquiryAlert: hs, sendBusinessInquiryConfirmationEmail: hs } });

const { default: shipmentsRouter } = await import('../routes/shipmentsRouter.js');
const { default: quoteStatusRouter } = await import('../routes/quoteStatusRouter.js');
const { default: hubspotSyncRouter } = await import('../routes/hubspotSyncRouter.js');
const { default: bookingRouter } = await import('../routes/bookingRouter.js');
const { generateBookingToken } = await import('../utils/bookingLinks.js');
const { generateStatusToken } = await import('../utils/quoteStatusToken.js');
const { quoteStatusLimiter, bookingTokenLimiter } = await import('../middleware/rateLimit.js');

const app = express();
app.use(express.json());
app.use('/api/quote-status', quoteStatusRouter);
app.use('/api', shipmentsRouter);
app.use('/api/integrations', hubspotSyncRouter);
app.use('/book', bookingRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); globalThis.fetch = realFetch; });

const post = async (path, body, headers = {}) => {
  const r = await realFetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => ({})) };
};

const FORM = {
  firstName: 'Jordan', lastName: 'Example', customerEmail: 'customer@example.com', customerPhone: '5550100123',
  pickupCity: 'Atlanta', pickupState: 'GA', deliveryCity: 'Tampa', deliveryState: 'FL',
  vehicleYear: '2020', vehicleMake: 'Toyota', vehicleModel: 'Camry', runningCondition: 'Running', transportType: 'Open',
  preferredPickupWindow: 'Within 2 weeks', vehicleHeightMod: 'No', captchaToken: 'captcha',
};
const FULL = { gold_package__total_price: '598.00', silver_package__total_price: '412.31', silver_package__paid_to_ra: '61.24', silver_package__paid_to_carrier: '351.07' };
let clock = Date.parse('2026-12-30T10:00:00Z');
const sync = (ref, fields, status = 'Approved') =>
  post('/api/integrations/hubspot-pricing', { quote_number: ref, hs_lastmodifieddate: new Date((clock += 60000)).toISOString(), cd_pricing_status: status, ...fields }, { 'X-Webhook-Secret': 'sync-secret-test-only' });
const submit = (over = {}) => post('/api/quotes', { ...FORM, ...over });
const status = (statusToken) => post('/api/quote-status', { statusToken });

beforeEach(() => { db.reset(); quoteStatusLimiter.reset(); bookingTokenLimiter.reset(); failQuoteReads = false; });

describe('POST /api/quotes response', () => {
  test('returns only the reference and a status token, never the saved row', async () => {
    const r = await submit();
    assert.equal(r.status, 201);
    assert.deepEqual(Object.keys(r.body).sort(), ['referenceId', 'statusToken']);
    assert.match(r.body.referenceId, /^RA-\d+$/);
    assert.match(r.body.statusToken, /^qs1\./);
    assert.equal(db.rows('quotes').length, 1, 'the quote is saved exactly once');
  });

  test('a status token failure never fails the quote', async () => {
    const saved = process.env.BOOKING_LINK_SECRET;
    delete process.env.BOOKING_LINK_SECRET;
    try {
      const r = await submit();
      assert.equal(r.status, 201);
      assert.equal(r.body.statusToken, null);
      assert.ok(r.body.referenceId);
    } finally {
      process.env.BOOKING_LINK_SECRET = saved;
    }
  });

  test('rollback switch: no status token for new quotes, open screens get the fallback; quotes still save', async () => {
    const open = (await submit()).body;
    await sync(open.referenceId, FULL);
    process.env.QUOTE_CONFIRMATION_PRICES_DISABLED = 'true';
    try {
      const r = await submit();
      assert.equal(r.status, 201);
      assert.equal(r.body.statusToken, null);
      const s = await status(open.statusToken);
      assert.equal(s.status, 503);
      assert.deepEqual(s.body, { state: 'error' });
    } finally {
      delete process.env.QUOTE_CONFIRMATION_PRICES_DISABLED;
    }
    assert.equal((await status(open.statusToken)).body.state, 'approved', 'back on once the switch is removed');
  });
});

describe('POST /api/quote-status', () => {
  test('in progress → approved, with stored prices, payment split and working booking links', async () => {
    const { body: created } = await submit();
    const first = await status(created.statusToken);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.equal(first.body.state, 'in_progress');
    assert.equal(first.body.reference, created.referenceId);
    assert.equal(first.body.vehicle, '2020 Toyota Camry');
    assert.equal(first.body.options, undefined, 'no prices before approval');

    await sync(created.referenceId, FULL);
    const r = await status(created.statusToken);
    assert.equal(r.body.state, 'approved');
    assert.equal(r.body.goldOnly, false);
    assert.equal(r.body.pickup, 'Atlanta, GA');
    assert.equal(r.body.delivery, 'Tampa, FL');
    assert.equal(r.body.transportType, 'Open');
    const [silver, gold] = r.body.options;
    assert.deepEqual({ ...silver, bookingUrl: undefined }, { package: 'silver', total: 412.31, payableToRoadAmerica: 61.24, payableToCarrierAtDelivery: 351.07, bookingUrl: undefined });
    assert.deepEqual({ ...gold, bookingUrl: undefined }, { package: 'gold', total: 598, payableToRoadAmerica: 598, payableToCarrierAtDelivery: 0, bookingUrl: undefined });
    for (const o of r.body.options) {
      const u = new URL(o.bookingUrl);
      assert.equal(u.pathname, `/book/${o.package}`);
      assert.equal(u.searchParams.get('src'), 'web');
      const lookup = await post('/book/api/lookup-by-token', { token: u.searchParams.get('token'), package: o.package });
      assert.equal(lookup.status, 200, 'the screen\'s link is a normal booking link');
      assert.equal(lookup.body.total, o.total, 'same price as the booking page');
    }
  });

  test('never returns internal or personal fields', async () => {
    const { body: created } = await submit();
    await sync(created.referenceId, FULL);
    const text = JSON.stringify((await status(created.statusToken)).body);
    for (const leak of ['customer', 'email', 'phone', 'Jordan', 'carrier_pay', 'cd_market', 'route_miles', 'pricing_status', 'silver_paid', 'gold_total_price', '"id"']) {
      assert.equal(text.includes(leak), false, leak);
    }
  });

  test('review: any non-approved status, including incomplete pricing, shows review and no prices', async () => {
    const { body: created } = await submit();
    await sync(created.referenceId, {}, 'Review Required');
    assert.equal((await status(created.statusToken)).body.state, 'review');
    await sync(created.referenceId, { ...FULL, silver_package__paid_to_ra: '' });
    const r = await status(created.statusToken);
    assert.equal(r.body.state, 'review');
    assert.equal(r.body.options, undefined);
  });

  test('approval revoked after display: the next check stops showing prices', async () => {
    const { body: created } = await submit();
    await sync(created.referenceId, FULL);
    assert.equal((await status(created.statusToken)).body.state, 'approved');
    await sync(created.referenceId, {}, 'Review Required');
    assert.equal((await status(created.statusToken)).body.state, 'review');
  });

  test('U.S. Virgin Islands delivery: manual review and no prices, even with the old switch set', async () => {
    process.env.USVI_PRICING_VERIFIED = 'true';
    try {
      const { body: created } = await submit({ deliveryCity: 'Charlotte Amalie', deliveryState: 'VI' });
      await sync(created.referenceId, FULL);
      const r = await status(created.statusToken);
      assert.equal(r.body.state, 'review');
      assert.equal(r.body.options, undefined);
    } finally {
      delete process.env.USVI_PRICING_VERIFIED;
    }
  });


  test('booked: once a package is selected (and stays booked after payment authorization)', async () => {
    const { body: created } = await submit();
    await sync(created.referenceId, FULL);
    const token = generateBookingToken(created.referenceId);
    assert.equal((await post('/book/api/confirm-by-token', { token, package: 'gold' })).status, 200);
    const r = await status(created.statusToken);
    assert.equal(r.body.state, 'booked');
    assert.equal(r.body.bookedPackage, 'gold');
    assert.equal(r.body.paymentAuthorized, false);
    assert.equal(new URL(r.body.continueUrl).pathname, '/book/gold');
    assert.equal(r.body.options, undefined);
    db.rows('payment_authorizations').push({ reference_id: created.referenceId, status: 'authorized', created_at: new Date().toISOString() });
    assert.equal((await status(created.statusToken)).body.paymentAuthorized, true);
  });

  test('expired: closed by staff or canceled', async () => {
    const { body: created } = await submit();
    await sync(created.referenceId, FULL);
    db.rows('quotes')[0].quote_status = 'Closed - Not Converted';
    assert.deepEqual([(await status(created.statusToken)).body.state, (await status(created.statusToken)).body.reason], ['expired', 'closed']);
    db.rows('quotes')[0].quote_status = 'New';
    db.rows('booking_cancellations').push({ reference_id: created.referenceId });
    assert.equal((await status(created.statusToken)).body.reason, 'canceled');
  });

  test('authorization: the reference alone, a booking token, a forged or expired token are all refused', async () => {
    const { body: created } = await submit();
    await sync(created.referenceId, FULL);
    for (const bad of [created.referenceId, generateBookingToken(created.referenceId), undefined, 'qs1.x.y']) {
      const r = await status(bad);
      assert.equal(r.status, 401, String(bad));
      assert.equal(r.body.state, 'invalid');
      assert.equal(r.body.options, undefined);
    }
    const old = generateStatusToken(created.referenceId, { nowMs: Date.now() - 3 * 3600_000 });
    const r = await status(old);
    assert.equal(r.status, 401);
    assert.equal(r.body.state, 'expired');
    const other = await status(generateStatusToken('RA-999999'));
    assert.equal(other.status, 404);
    assert.equal(other.body.state, 'invalid');
  });

  test('a database failure is a temporary error (503), not a wrong state', async () => {
    const { body: created } = await submit();
    failQuoteReads = true;
    const r = await status(created.statusToken);
    assert.equal(r.status, 503);
    assert.deepEqual(r.body, { state: 'error' });
  });

  test('polling is read only: no writes to any table', async () => {
    const { body: created } = await submit();
    await sync(created.referenceId, FULL);
    // Reading a table in the in-memory stand-in creates an empty entry, so compare rows only.
    const snapshot = () => JSON.stringify(Object.entries(db.tables).filter(([, rows]) => rows.length).sort());
    const before = snapshot();
    for (let i = 0; i < 5; i++) await status(created.statusToken);
    assert.equal(snapshot(), before);
  });

  test('rate limited per client', async () => {
    const { body: created } = await submit();
    let last;
    for (let i = 0; i < 201; i++) last = await status(created.statusToken);
    assert.equal(last.status, 429);
  });
});

describe('POST /api/quote-status: route and booking details', () => {
  test('U.S. Virgin Islands: route and arrival port from the delivery city, St. John via Crown Bay', async () => {
    const { body: created } = await submit({ deliveryCity: 'St. John', deliveryState: 'VI' });
    await sync(created.referenceId, FULL);
    const r = await status(created.statusToken);
    assert.deepEqual(r.body.usvi, { identified: true, island: 'St. John', arrivalPort: 'Crown Bay, St. Thomas', departurePort: 'Port Everglades, Fort Lauderdale, Florida', viaOtherIsland: true });
    const unknown = (await submit({ deliveryCity: 'Somewhere', deliveryState: 'VI' })).body;
    await sync(unknown.referenceId, FULL);
    assert.deepEqual((await status(unknown.statusToken)).body.usvi, { identified: false, departurePort: 'Port Everglades, Fort Lauderdale, Florida' });
    const mainland = (await submit()).body;
    assert.equal((await status(mainland.statusToken)).body.usvi, null);
  });

  test('booking in progress has a continue link; a confirmed booking has a view link instead', async () => {
    const { body: created } = await submit();
    await sync(created.referenceId, FULL);
    await post('/book/api/confirm-by-token', { token: generateBookingToken(created.referenceId), package: 'silver' });
    const inProgress = (await status(created.statusToken)).body;
    assert.equal(inProgress.bookingConfirmed, false);
    assert.equal(new URL(inProgress.continueUrl).pathname, '/book/silver');
    assert.equal(inProgress.viewUrl, null);
    db.rows('payment_authorizations').push({ reference_id: created.referenceId, status: 'authorized', created_at: new Date().toISOString() });
    const confirmed = (await status(created.statusToken)).body;
    assert.equal(confirmed.bookingConfirmed, true);
    assert.equal(confirmed.continueUrl, null);
    assert.equal(new URL(confirmed.viewUrl).pathname, '/book/silver');
    assert.equal(new URL(confirmed.viewUrl).searchParams.get('src'), 'web');
  });

  test('a confirmed booking whose package is no longer eligible gets no view link', async () => {
    const { body: created } = await submit();
    await sync(created.referenceId, FULL);
    await post('/book/api/confirm-by-token', { token: generateBookingToken(created.referenceId), package: 'gold' });
    db.rows('payment_authorizations').push({ reference_id: created.referenceId, status: 'authorized', created_at: new Date().toISOString() });
    await sync(created.referenceId, {}, 'Review Required');
    const r = (await status(created.statusToken)).body;
    assert.equal(r.bookingConfirmed, true);
    assert.equal(r.viewUrl, null);
  });

  test('booking lookups carry a masked email, never the full address', async () => {
    const { body: created } = await submit();
    await sync(created.referenceId, FULL);
    const r = await post('/book/api/lookup-by-token', { token: generateBookingToken(created.referenceId), package: 'gold' });
    assert.equal(r.body.maskedEmail, 'c•••r@example.com');
    assert.equal(JSON.stringify(r.body).includes('customer@example.com'), false);
  });
});
