// Customer journey analytics, end to end through the real routes: quote
// submission → pricing sync → confirmation-screen beacons → booking from the
// website and from the email link → selection, details, checkout. In-memory
// database; reCAPTCHA, Stripe, HubSpot and email are stubbed; nothing external
// is contacted.
import { test, describe, mock, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createMemorySupabase } from './helpers/memorySupabase.js';
import { cancellationHubspotStubs } from './helpers/cancellationFakes.js';

process.env.HUBSPOT_SYNC_WEBHOOK_SECRET = 'sync-secret-test-only';
process.env.BOOKING_LINK_SECRET = 'booking-link-secret-test-only';
process.env.RECAPTCHA_SECRET_KEY = 'recaptcha-test-only';
delete process.env.JOURNEY_ANALYTICS_DISABLED;

const db = createMemorySupabase({ unique: { booking_selections: [['reference_id']], quotes: [['reference_id']], journey_events: [['dedupe_key']] } });
let nextRef = 400000;
let journeyFailure = null; // 'error' | 'throw' | null
const realFrom = db.client.from;
db.client.from = (table) => {
  if (table === 'journey_events' && journeyFailure === 'throw') throw new Error('connection refused');
  if (table === 'journey_events' && journeyFailure === 'error') {
    const b = { upsert: () => b, insert: () => b, then: (res) => Promise.resolve({ data: null, error: { code: '42P01', message: 'relation "journey_events" does not exist' } }).then(res) };
    return b;
  }
  const q = realFrom(table);
  if (table === 'quotes') {
    const insert = q.insert;
    q.insert = (p) => insert({ reference_id: `RA-${++nextRef}`, ...p });
  }
  return q;
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (String(url).startsWith('https://www.google.com/recaptcha/')) return new Response(JSON.stringify({ success: true, score: 0.9, action: 'submit_quote' }));
  return realFetch(url, opts);
};

const hs = async () => null;
const sessions = [];
const fakeStripe = {
  checkout: { sessions: { async create(params) { sessions.push(params); return { id: `cs_test_${sessions.length}`, url: 'https://checkout.invalid/x', payment_intent: null, livemode: false }; }, async expire() { return {}; }, async retrieve() { return {}; } } },
  paymentIntents: { async retrieve() { return {}; } },
};
const realStripeClient = await import('../utils/stripeClient.js?real-for-journey');
mock.module('../supabaseClient.js', { exports: { default: db.client } });
mock.module('../utils/stripeClient.js', { exports: { getStripeClient: () => fakeStripe, getStripeEnvironment: () => 'test', isAmbiguousStripeError: realStripeClient.isAmbiguousStripeError, validateStripeKeyEnvironment: realStripeClient.validateStripeKeyEnvironment } });
mock.module('../utils/hubspotTickets.js', { exports: { finalizeCaptureOutcome: hs, syncCardHoldStatusToHubspot: hs, resolveTicketId: hs, getLatestTrackingStatusFromHubspot: hs, syncBookingDetailsToHubspot: hs, syncSelectedPackageToHubspot: hs, selectLatestPropertyHistoryEntry: () => null, formatPoc: () => '', toHubspotDateMillis: () => null, ...cancellationHubspotStubs(hs) } });
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: hs } });
mock.module('../notifications/adminAlerts.js', { exports: { sendRouteChangeReviewAlert: hs, sendNewBusinessInquiryAlert: hs, sendBusinessInquiryConfirmationEmail: hs } });

const { default: shipmentsRouter } = await import('../routes/shipmentsRouter.js');
const { default: quoteStatusRouter } = await import('../routes/quoteStatusRouter.js');
const { default: journeyRouter } = await import('../routes/journeyRouter.js');
const { default: hubspotSyncRouter } = await import('../routes/hubspotSyncRouter.js');
const { default: bookingRouter } = await import('../routes/bookingRouter.js');
const { flushJourneyEvents, journeyIdFor } = await import('../utils/journeyEvents.js');
const { generateBookingToken } = await import('../utils/bookingLinks.js');
const { quoteStatusLimiter, bookingTokenLimiter, journeyEventLimiter, bookingEmailLookupLimiter } = await import('../middleware/rateLimit.js');

const app = express();
app.use(express.json());
app.use('/api/quote-status', quoteStatusRouter);
app.use('/api/journey', journeyRouter);
app.use('/api', shipmentsRouter);
app.use('/api/integrations', hubspotSyncRouter);
app.use('/book', bookingRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); globalThis.fetch = realFetch; });

const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148';
const post = async (path, body, headers = {}) => {
  const r = await realFetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': MOBILE_UA, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const FORM = {
  firstName: 'Jordan', lastName: 'Example', customerEmail: 'customer@example.com', customerPhone: '5550100123',
  pickupCity: 'Atlanta', pickupState: 'GA', deliveryCity: 'Tampa', deliveryState: 'FL', vehicleYear: '2020', vehicleMake: 'Toyota', vehicleModel: 'Camry',
  runningCondition: 'Running', transportType: 'Open', preferredPickupWindow: 'Within 2 weeks', vehicleHeightMod: 'No', captchaToken: 'captcha',
};
const FULL = { gold_package__total_price: '598.00', silver_package__total_price: '412.31', silver_package__paid_to_ra: '61.24', silver_package__paid_to_carrier: '351.07' };
let clock = Date.parse('2026-12-30T10:00:00Z');
const sync = (ref, fields, status = 'Approved') =>
  post('/api/integrations/hubspot-pricing', { quote_number: ref, hs_lastmodifieddate: new Date((clock += 60000)).toISOString(), cd_pricing_status: status, ...fields }, { 'X-Webhook-Secret': 'sync-secret-test-only' });
const beacon = (statusToken, events, contentType = 'text/plain;charset=UTF-8') =>
  post('/api/journey/events', JSON.stringify({ statusToken, events }), { 'content-type': contentType });
let idn = 0;
const ev = (event, detail = {}) => ({ event, id: `evt${String(++idn).padStart(6, '0')}`, detail });
const events = async () => { await flushJourneyEvents(); return db.rows('journey_events'); };
const named = async (name) => (await events()).filter((e) => e.event === name);

beforeEach(() => {
  db.reset();
  journeyFailure = null;
  sessions.length = 0;
  for (const l of [quoteStatusLimiter, bookingTokenLimiter, journeyEventLimiter, bookingEmailLookupLimiter]) l.reset();
});

describe('server events', () => {
  test('quote submission: one pseudonymous event with allow-listed attribution and device class', async () => {
    const { body } = await post('/api/quotes', { ...FORM, attribution: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'winter', landing_path: '/car-shipping-routes/florida', referrer_host: 'google.com', click_id: 'google', email: 'leak@example.com', gclid: 'secret-click-value' } });
    const [e, ...rest] = await named('quote_submitted');
    assert.equal(rest.length, 0);
    assert.equal(e.journey_id, journeyIdFor(body.referenceId));
    assert.equal(e.device, 'mobile');
    assert.equal(e.source, 'server');
    assert.deepEqual(e.detail, { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'winter', referrer_host: 'google.com', landing_path: '/car-shipping-routes/florida', click_id: 'google', transport_type: 'Open', gold_only: false });
    const text = JSON.stringify(await events());
    for (const leak of [body.referenceId, 'customer@example.com', 'Jordan', '5550100123', 'leak@example.com', 'secret-click-value', 'Atlanta', 'iPhone']) assert.equal(text.includes(leak), false, leak);
  });

  test('pricing approved once, even when the sync runs again', async () => {
    const { body } = await post('/api/quotes', FORM);
    await sync(body.referenceId, FULL);
    await sync(body.referenceId, FULL);
    assert.equal((await named('pricing_approved')).length, 1);
    assert.equal((await named('pricing_review')).length, 0);
  });

  test('review and incomplete pricing are recorded as review', async () => {
    const a = (await post('/api/quotes', FORM)).body;
    await sync(a.referenceId, {}, 'Review Required');
    const b = (await post('/api/quotes', FORM)).body;
    await sync(b.referenceId, { ...FULL, gold_package__total_price: '' });
    const kinds = (await named('pricing_review')).map((e) => e.detail.kind).sort();
    assert.deepEqual(kinds, ['incomplete', 'review']);
  });

  test('booking channel: web from the screen\'s links, email from the email links, unknown otherwise', async () => {
    const { body } = await post('/api/quotes', FORM);
    const emailSync = await sync(body.referenceId, FULL);
    assert.equal(new URL(emailSync.body.goldBookingUrl).searchParams.get('src'), 'email');
    const status = await post('/api/quote-status', { statusToken: body.statusToken });
    const webGold = new URL(status.body.options.find((o) => o.package === 'gold').bookingUrl);
    assert.equal(webGold.searchParams.get('src'), 'web');

    await post('/book/api/lookup-by-token', { token: webGold.searchParams.get('token'), package: 'gold', src: 'web' });
    await post('/book/api/lookup-by-token', { token: webGold.searchParams.get('token'), package: 'gold', src: 'web' }); // reload: no duplicate
    await post('/book/api/lookup-by-token', { token: new URL(emailSync.body.silverBookingUrl).searchParams.get('token'), package: 'silver', src: 'email' });
    await post('/book/api/lookup-by-token', { token: generateBookingToken(body.referenceId), package: 'gold' }); // no src
    await post('/book/api/lookup', { reference: body.referenceId, email: 'customer@example.com', package: 'gold' });
    const opened = (await named('booking_opened')).map((e) => `${e.channel}:${e.package}:${e.detail.via}`).sort();
    assert.deepEqual(opened, ['email:silver:link', 'unknown:gold:link', 'unknown:gold:reference_lookup', 'web:gold:link']);
  });

  test('selection, details and checkout: recorded once, with channel and package', async () => {
    const { body } = await post('/api/quotes', FORM);
    await sync(body.referenceId, FULL);
    const token = generateBookingToken(body.referenceId);
    await post('/book/api/confirm-by-token', { token, package: 'silver', src: 'web' });
    await post('/book/api/confirm-by-token', { token, package: 'silver', src: 'web' }); // double click
    const selected = await named('package_selected');
    assert.equal(selected.length, 1);
    assert.deepEqual([selected[0].channel, selected[0].package], ['web', 'silver']);

    db.rows('booking_details').push({ reference_id: body.referenceId, status: 'ready_for_payment', pending_customer_confirmation: false });
    const r = await post('/book/api/create-checkout-session-by-token', { token, src: 'web' });
    assert.equal(r.status, 200);
    const [checkout] = await named('checkout_started');
    assert.deepEqual([checkout.channel, checkout.package, checkout.detail.amount_cents], ['web', 'silver', 6124]);
  });

  test('analytics failures never affect quotes, the status screen or bookings', async () => {
    for (const mode of ['error', 'throw']) {
      journeyFailure = mode;
      const q = await post('/api/quotes', FORM);
      assert.equal(q.status, 201, mode);
      assert.ok(q.body.statusToken);
      assert.equal((await sync(q.body.referenceId, FULL)).status, 200);
      assert.equal((await post('/api/quote-status', { statusToken: q.body.statusToken })).body.state, 'approved');
      const token = generateBookingToken(q.body.referenceId);
      assert.equal((await post('/book/api/lookup-by-token', { token, package: 'gold', src: 'web' })).status, 200);
      assert.equal((await post('/book/api/confirm-by-token', { token, package: 'gold' })).status, 200);
      assert.equal((await beacon(q.body.statusToken, [ev('prices_viewed')])).status, 204);
      await flushJourneyEvents();
    }
  });

  test('kill switch: nothing is recorded', async () => {
    process.env.JOURNEY_ANALYTICS_DISABLED = 'true';
    try {
      const { body } = await post('/api/quotes', FORM);
      await sync(body.referenceId, FULL);
      assert.equal((await events()).length, 0);
    } finally {
      delete process.env.JOURNEY_ANALYTICS_DISABLED;
    }
  });
});

describe('browser beacons: POST /api/journey/events', () => {
  test('accepted for the token\'s own quote, sent as text/plain; milestones once, departures each time', async () => {
    const { body } = await post('/api/quotes', FORM);
    const r = await beacon(body.statusToken, [
      ev('confirmation_shown', { has_status: true }),
      ev('page_left', { state: 'in_progress', wait_bucket: '30-60s', elapsed_s: 41 }),
      ev('page_returned', { state: 'in_progress', away_s: 20 }),
      ev('page_left', { state: 'in_progress', wait_bucket: '1-2m', elapsed_s: 70 }),
    ]);
    assert.equal(r.status, 204);
    await beacon(body.statusToken, [ev('prices_viewed', { options: 2, elapsed_s: 160 }), ev('prices_viewed', { options: 2, elapsed_s: 170 })]);
    await beacon(body.statusToken, [ev('book_clicked', { package: 'gold' })], 'application/json');
    const all = await events();
    const count = (n) => all.filter((e) => e.event === n).length;
    assert.equal(count('confirmation_shown'), 1);
    assert.equal(count('page_left'), 2);
    assert.equal(count('page_returned'), 1);
    assert.equal(count('prices_viewed'), 1, 'viewed counted once');
    const click = all.find((e) => e.event === 'book_clicked');
    assert.deepEqual([click.channel, click.package, click.source, click.device], ['web', 'gold', 'browser', 'mobile']);
    assert.ok(all.filter((e) => e.source === 'browser').every((e) => e.journey_id === journeyIdFor(body.referenceId)));
  });

  test('refused quietly (204, nothing stored): no token, a booking token, a reference, server-only or unknown events', async () => {
    const { body } = await post('/api/quotes', FORM);
    await flushJourneyEvents();
    const before = (await events()).length;
    for (const token of [undefined, body.referenceId, generateBookingToken(body.referenceId), 'qs1.forged.sig']) {
      assert.equal((await beacon(token, [ev('prices_viewed')])).status, 204);
    }
    await beacon(body.statusToken, [ev('payment_authorized', { amount_cents: 1 }), ev('booking_completed'), ev('something_else'), { event: 'prices_viewed', id: 'x' }]);
    assert.equal((await post('/api/journey/events', 'not json', { 'content-type': 'text/plain' })).status, 204);
    assert.equal((await events()).length, before);
  });

  test('at most 10 events per beacon', async () => {
    const { body } = await post('/api/quotes', FORM);
    await flushJourneyEvents();
    await beacon(body.statusToken, Array.from({ length: 15 }, () => ev('page_left', { state: 'in_progress' })));
    assert.equal((await named('page_left')).length, 10);
  });

  test('package exposure: each detailed card once per package; summary once; a card view without a package is refused', async () => {
    const { body } = await post('/api/quotes', FORM);
    await beacon(body.statusToken, [
      ev('price_summary_viewed', { options: 2 }), ev('price_summary_viewed', { options: 2 }),
      ev('package_card_viewed', { package: 'silver' }), ev('package_card_viewed', { package: 'silver' }),
      ev('package_card_viewed', { package: 'gold' }), ev('package_card_viewed', {}), ev('package_card_viewed', { package: 'platinum' }),
    ]);
    await beacon(body.statusToken, [ev('package_card_viewed', { package: 'gold' })]); // a reload: still once
    assert.equal((await named('price_summary_viewed')).length, 1);
    const cards = await named('package_card_viewed');
    assert.deepEqual(cards.map((c) => c.package).sort(), ['gold', 'silver']);
    assert.ok(cards.every((c) => c.source === 'browser' && c.journey_id === journeyIdFor(body.referenceId)));
  });
});
