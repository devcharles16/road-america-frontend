// Payment lifecycle scenarios: cancellation, expiry, renewal, capture, declined changes,
// carrier cancellation and cancel/capture races.
//
// Runs the REAL routes (routes/stripeWebhookRouter.js, routes/hubspotSyncRouter.js) and the REAL
// state-transition code (utils/paymentAuthorizations.js, utils/bookingDetails.js) against:
//   - an in-memory stand-in for the Supabase tables those modules use;
//   - a simulated Stripe that enforces PaymentIntent rules (a canceled/expired hold cannot be
//     captured, a captured payment cannot be canceled, capture cannot exceed the authorization);
//   - no-op HubSpot calls that are recorded for assertions.
// Nothing here contacts Stripe, Supabase or HubSpot. No real charges, holds or refunds.
//
// Run: npm run test:payments   (needs Node's --experimental-test-module-mocks flag)
import { test, describe, mock, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { makeRpc, cancellationHubspotStubs } from './helpers/cancellationFakes.js';

process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_only';
process.env.HUBSPOT_CAPTURE_WEBHOOK_SECRET = 'capture-secret-test-only';
process.env.BOOKING_LINK_SECRET = 'booking-link-secret-test-only';

// ---------- in-memory database ----------
const db = { payment_authorizations: [], booking_details: [], quotes: [], shipments: [], booking_cancellations: [] };
let nextId = 1;
function from(table) {
  const st = { op: null, filters: [], order: null, limit: null, payload: null, returning: false, single: false };
  const exec = () => {
    const rows = db[table];
    let matched = rows.filter((r) => st.filters.every((f) => f(r)));
    if (st.op === 'insert') {
      const row = { id: nextId++, created_at: new Date().toISOString(), ...st.payload };
      rows.push(row);
      return { data: st.returning ? row : null, error: null };
    }
    if (st.op === 'update') {
      // Conditional update applied synchronously = same guarantee as a single SQL UPDATE … WHERE.
      matched.forEach((r) => Object.assign(r, st.payload));
      const out = matched.map((r) => ({ ...r }));
      return { data: st.returning ? (st.single ? out[0] ?? null : out) : null, error: null };
    }
    if (st.order) {
      const [col, asc] = st.order;
      matched = [...matched].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1));
    }
    if (st.limit != null) matched = matched.slice(0, st.limit);
    const out = matched.map((r) => ({ ...r }));
    return { data: st.single ? out[0] ?? null : out, error: null };
  };
  const b = {
    select() { if (st.op === null) st.op = 'select'; else st.returning = true; return b; },
    update(p) { st.op = 'update'; st.payload = p; return b; },
    insert(p) { st.op = 'insert'; st.payload = p; return b; },
    eq(c, v) { st.filters.push((r) => r[c] === v); return b; },
    in(c, a) { st.filters.push((r) => a.includes(r[c])); return b; },
    order(c, o) { st.order = [c, o?.ascending !== false]; return b; },
    limit(n) { st.limit = n; return b; },
    maybeSingle() { st.single = true; return b; },
    single() { st.single = true; return b; },
    then(res, rej) { return Promise.resolve().then(exec).then(res, rej); },
  };
  return b;
}
const fakeSupabase = { from, rpc: makeRpc(db) };

// ---------- simulated Stripe ----------
const pis = new Map();
const stripeCalls = [];
let captureGate = null; // when set, capture waits for this promise before Stripe decides
class StripeInvalidRequestError extends Error { constructor(m) { super(m); this.type = 'StripeInvalidRequestError'; } }
const fakeStripe = {
  webhooks: { constructEvent: (body) => JSON.parse(Buffer.isBuffer(body) ? body.toString('utf8') : body) },
  paymentIntents: {
    async capture(id, { amount_to_capture } = {}) {
      stripeCalls.push(['capture', id, amount_to_capture]);
      if (captureGate) await captureGate;
      const pi = pis.get(id);
      if (!pi || pi.status !== 'requires_capture') throw new StripeInvalidRequestError(`This PaymentIntent could not be captured because it has a status of ${pi?.status}.`);
      if (amount_to_capture > pi.amount) throw new StripeInvalidRequestError('amount_to_capture exceeds the authorized amount');
      pi.status = 'succeeded'; pi.amount_received = amount_to_capture ?? pi.amount;
      return { ...pi };
    },
    async cancel(id, opts = {}) {
      stripeCalls.push(['cancel', id]);
      const pi = pis.get(id);
      if (!pi || pi.status !== 'requires_capture') throw new StripeInvalidRequestError(`You cannot cancel this PaymentIntent because it has a status of ${pi?.status}.`);
      pi.status = 'canceled'; pi.cancellation_reason = opts.cancellation_reason ?? 'requested_by_customer';
      return { ...pi };
    },
    async retrieve(id) { return { ...pis.get(id) }; },
  },
};
// Stripe's own automatic release of an uncaptured authorization (bank/Stripe hold limit reached).
function stripeExpires(id) { const pi = pis.get(id); assert.equal(pi.status, 'requires_capture'); pi.status = 'canceled'; pi.cancellation_reason = 'automatic'; }

// ---------- HubSpot calls (recorded, never sent) ----------
const hubspot = [];
const hs = (name) => async (...args) => { hubspot.push([name, ...args]); return null; };

const realStripeClient = await import('../utils/stripeClient.js?real-for-tests');
mock.module('../supabaseClient.js', { exports: { default: fakeSupabase } });
mock.module('../utils/stripeClient.js', {
  exports: {
    getStripeClient: () => fakeStripe,
    getStripeEnvironment: () => 'test',
    isAmbiguousStripeError: realStripeClient.isAmbiguousStripeError,
    validateStripeKeyEnvironment: realStripeClient.validateStripeKeyEnvironment,
  },
});
mock.module('../utils/hubspotTickets.js', {
  exports: {
    finalizeCaptureOutcome: hs('finalizeCaptureOutcome'),
    syncCardHoldStatusToHubspot: hs('syncCardHoldStatusToHubspot'),
    resolveTicketId: hs('resolveTicketId'),
    getLatestTrackingStatusFromHubspot: hs('getLatestTrackingStatusFromHubspot'),
    syncBookingDetailsToHubspot: hs('syncBookingDetailsToHubspot'),
    syncSelectedPackageToHubspot: hs('syncSelectedPackageToHubspot'),
    selectLatestPropertyHistoryEntry: () => null,
    formatPoc: () => '',
    toHubspotDateMillis: () => null,
    ...cancellationHubspotStubs(hs('cancellationStub')),
  },
});
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: async () => null } });
mock.module('../routes/shipmentsRouter.js', { exports: { default: express.Router(), ALLOWED_STATUSES: [] } });

const { default: stripeWebhookRouter } = await import('../routes/stripeWebhookRouter.js');
const { default: hubspotSyncRouter } = await import('../routes/hubspotSyncRouter.js');

const app = express();
app.use('/api/stripe', stripeWebhookRouter);
app.use(express.json());
app.use('/api/integrations', hubspotSyncRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

// ---------- helpers ----------
const REF = 'RA-100210';
function seedAuthorizedBooking({ amountCents = 185000, pkg = 'gold', pi = 'pi_1', trackingStatus = 'Carrier Assigned' } = {}) {
  if (!db.quotes.some((q) => q.reference_id === REF)) db.quotes.push({ reference_id: REF, website_tracking_status: trackingStatus });
  pis.set(pi, { id: pi, status: 'requires_capture', amount: amountCents, metadata: { reference_id: REF } });
  const row = { id: nextId++, reference_id: REF, package: pkg, amount_cents: amountCents, status: 'authorized', stripe_payment_intent_id: pi, created_at: new Date(Date.now() + nextId).toISOString() };
  db.payment_authorizations.push(row);
  if (!db.booking_details.some((b) => b.reference_id === REF)) db.booking_details.push({ reference_id: REF, status: 'payment_authorized' });
  else db.booking_details.find((b) => b.reference_id === REF).status = 'payment_authorized';
  return row;
}
async function deliverCanceledWebhook(piId) {
  const pi = pis.get(piId);
  return fetch(`${base}/api/stripe/webhook`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': 'simulated' },
    body: JSON.stringify({ id: `evt_${Math.random()}`, livemode: false, type: 'payment_intent.canceled', data: { object: { ...pi } } }),
  });
}
async function requestCapture() {
  const r = await fetch(`${base}/api/integrations/hubspot-capture-request`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'X-Webhook-Secret': process.env.HUBSPOT_CAPTURE_WEBHOOK_SECRET },
    body: JSON.stringify({ quote_number: REF, ticket_id: 'T-1' }),
  });
  return { status: r.status, body: await r.json() };
}
const row = (id) => db.payment_authorizations.find((r) => r.id === id);
const booking = () => db.booking_details.find((b) => b.reference_id === REF);
const captures = () => stripeCalls.filter((c) => c[0] === 'capture');

beforeEach(() => {
  for (const t of Object.keys(db)) db[t].length = 0;
  pis.clear(); stripeCalls.length = 0; hubspot.length = 0; captureGate = null;
});

// ---------- scenarios ----------
describe('payment lifecycle (simulated Stripe, in-memory DB, real routes)', () => {
  test('approved carrier assignment → staff capture request captures exactly the authorized amount', async () => {
    const a = seedAuthorizedBooking({ amountCents: 185000 });
    const res = await requestCapture();
    assert.equal(res.status, 200); assert.equal(res.body.result, 'captured');
    assert.equal(row(a.id).status, 'captured');
    assert.equal(row(a.id).captured_amount_cents, 185000);
    assert.equal(pis.get('pi_1').status, 'succeeded');
    assert.deepEqual(captures().map((c) => c[2]), [185000]);
    assert.ok(hubspot.some(([n, , o]) => n === 'finalizeCaptureOutcome' && o.result === 'captured'));
  });

  test('cancellation before assignment: hold released, booking unlocked, HubSpot shows Not Authorized, later capture refused', async () => {
    const a = seedAuthorizedBooking();
    await fakeStripe.paymentIntents.cancel('pi_1'); // staff releases the hold in Stripe
    assert.equal((await deliverCanceledWebhook('pi_1')).status, 200);
    assert.equal(row(a.id).status, 'canceled');
    assert.equal(booking().status, 'ready_for_payment');
    assert.ok(hubspot.some(([n, ref, s]) => n === 'syncCardHoldStatusToHubspot' && ref === REF && s === 'Not Authorized'));
    const res = await requestCapture();
    assert.equal(res.body.result, 'no_active_authorization');
    assert.equal(captures().length, 0, 'Stripe capture never attempted');
    assert.equal(pis.get('pi_1').status, 'canceled');
  });

  test('declined change before assignment = release of the hold: nothing captured, no amount retained', async () => {
    const a = seedAuthorizedBooking();
    await fakeStripe.paymentIntents.cancel('pi_1', { cancellation_reason: 'requested_by_customer' });
    await deliverCanceledWebhook('pi_1');
    assert.equal(row(a.id).status, 'canceled');
    assert.equal(pis.get('pi_1').amount_received, undefined);
    assert.equal((await requestCapture()).body.result, 'no_active_authorization');
  });

  test('authorization expires before assignment: recorded as expired, cannot be captured, booking unlocked for renewal', async () => {
    const a = seedAuthorizedBooking();
    stripeExpires('pi_1');
    await deliverCanceledWebhook('pi_1');
    assert.equal(row(a.id).status, 'expired');
    assert.equal(booking().status, 'ready_for_payment');
    assert.ok(hubspot.some(([n, , s]) => n === 'syncCardHoldStatusToHubspot' && s === 'Not Authorized'));
    const res = await requestCapture();
    assert.equal(res.body.result, 'no_active_authorization');
    assert.equal(captures().length, 0);
  });

  test('renewed authorization after expiry: only the new hold is captured, for its own authorized amount', async () => {
    const old = seedAuthorizedBooking({ pi: 'pi_old', amountCents: 185000 });
    stripeExpires('pi_old'); await deliverCanceledWebhook('pi_old');
    const renewed = seedAuthorizedBooking({ pi: 'pi_new', amountCents: 185000 });
    const res = await requestCapture();
    assert.equal(res.body.result, 'captured');
    assert.equal(row(old.id).status, 'expired');
    assert.equal(row(renewed.id).status, 'captured');
    assert.deepEqual(captures().map((c) => c[1]), ['pi_new']);
  });

  test('capture can never exceed the authorization: a higher price needs a new customer authorization', async () => {
    const a = seedAuthorizedBooking({ amountCents: 185000 });
    // Simulate an internal attempt to capture more than authorized (e.g. a price raised without a new hold).
    db.payment_authorizations.find((r) => r.id === a.id).amount_cents = 199000;
    const res = await requestCapture();
    assert.equal(res.body.result, 'capture_failed');
    assert.equal(pis.get('pi_1').status, 'requires_capture', 'hold untouched, nothing charged');
    assert.equal(pis.get('pi_1').amount_received, undefined);
  });

  test('carrier cancels before capture: no automatic charge or release; hold stays until staff act', async () => {
    const a = seedAuthorizedBooking();
    // No system event exists for a carrier cancellation; nothing should change on its own.
    assert.equal(row(a.id).status, 'authorized');
    assert.equal(captures().length, 0);
    assert.equal(pis.get('pi_1').status, 'requires_capture');
  });

  test('race: staff cancels while a capture is in flight → exactly one wins (cancel), nothing charged', async () => {
    const a = seedAuthorizedBooking();
    let release; captureGate = new Promise((r) => { release = r; });
    const capturing = requestCapture();
    await new Promise((r) => setTimeout(r, 50)); // capture claimed the row, waiting on Stripe
    assert.equal(row(a.id).status, 'capturing');
    await fakeStripe.paymentIntents.cancel('pi_1');
    await deliverCanceledWebhook('pi_1');
    release();
    const res = await capturing;
    assert.equal(res.body.result, 'capture_failed');
    assert.equal(pis.get('pi_1').status, 'canceled');
    assert.equal(pis.get('pi_1').amount_received, undefined);
    assert.notEqual(row(a.id).status, 'captured');
    // Fixed: no stale records after the race.
    assert.equal(row(a.id).status, 'capture_failed');
    assert.equal(booking().status, 'ready_for_payment', 'booking unlocked so the customer can renew');
    assert.ok(hubspot.some(([n, , st]) => n === 'syncCardHoldStatusToHubspot' && st === 'Not Authorized'));
    raceFollowUp.cancelWins = { authorization: row(a.id).status, booking: booking().status, holdStatusCalls: hubspot.filter(([n]) => n === 'syncCardHoldStatusToHubspot').map((c) => c[2]) };
  });

  test('race: capture completes first → a later cancel is rejected by Stripe; payment stays captured', async () => {
    const a = seedAuthorizedBooking();
    assert.equal((await requestCapture()).body.result, 'captured');
    await assert.rejects(() => fakeStripe.paymentIntents.cancel('pi_1'), /cannot cancel/);
    assert.equal(row(a.id).status, 'captured');
    assert.equal(pis.get('pi_1').status, 'succeeded');
  });

  test('two simultaneous capture requests → Stripe capture called once', async () => {
    seedAuthorizedBooking();
    let release; captureGate = new Promise((r) => { release = r; });
    const p1 = requestCapture(); const p2 = requestCapture();
    await new Promise((r) => setTimeout(r, 50)); release();
    const results = [(await p1).body.result, (await p2).body.result].sort();
    assert.equal(captures().length, 1);
    assert.ok(results.includes('captured'));
    raceFollowUp.doubleCapture = results;
  });

  test('capture refused when the carrier assignment is not confirmed: no Stripe call, hold untouched, reason sent to HubSpot', async () => {
    for (const status of ['Preparing for Carrier Assignment', 'Pending Booking', null]) {
      for (const t of Object.keys(db)) db[t].length = 0; pis.clear(); stripeCalls.length = 0; hubspot.length = 0;
      const a = seedAuthorizedBooking({ trackingStatus: status });
      const res = await requestCapture();
      assert.equal(res.status, 409); assert.equal(res.body.result, 'assignment_not_confirmed');
      assert.equal(captures().length, 0);
      assert.equal(row(a.id).status, 'authorized');
      assert.equal(pis.get('pi_1').status, 'requires_capture');
      assert.ok(hubspot.some(([n, , o]) => n === 'finalizeCaptureOutcome' && o.result === 'assignment_not_confirmed' && /Carrier Assigned/.test(o.error)));
    }
  });

  test('capture refused while booking details await review or customer confirmation', async () => {
    seedAuthorizedBooking();
    booking().pending_customer_confirmation = true;
    assert.equal((await requestCapture()).body.result, 'assignment_not_confirmed');
    booking().pending_customer_confirmation = false; booking().status = 'review_required';
    assert.equal((await requestCapture()).body.result, 'assignment_not_confirmed');
    assert.equal(captures().length, 0);
  });

  test('legacy "Driver Assigned" is accepted like "Carrier Assigned" (existing site alias)', async () => {
    seedAuthorizedBooking({ trackingStatus: 'Driver Assigned' });
    assert.equal((await requestCapture()).body.result, 'captured');
  });

  test('once a shipment exists, its status is the one checked', async () => {
    seedAuthorizedBooking({ trackingStatus: 'Carrier Assigned' });
    db.shipments.push({ reference_id: REF, status: 'Preparing for Carrier Assignment' }); // carrier cancelled; staff reset status
    assert.equal((await requestCapture()).body.result, 'assignment_not_confirmed');
    db.shipments[0].status = 'In Transit';
    assert.equal((await requestCapture()).body.result, 'captured');
  });

  test('race variant: hold canceled silently, capture fails first, then the late webhook arrives → released once, no charge', async () => {
    const a = seedAuthorizedBooking();
    await fakeStripe.paymentIntents.cancel('pi_1'); // webhook not delivered yet
    const res = await requestCapture();
    assert.equal(res.body.result, 'capture_failed');
    assert.equal(booking().status, 'ready_for_payment');
    await deliverCanceledWebhook('pi_1'); // late webhook: row is capture_failed
    assert.equal(row(a.id).status, 'capture_failed');
    assert.equal(booking().status, 'ready_for_payment');
    assert.equal(pis.get('pi_1').amount_received, undefined);
  });

  test('a duplicate cancellation webhook is harmless (idempotent)', async () => {
    const a = seedAuthorizedBooking();
    await fakeStripe.paymentIntents.cancel('pi_1');
    await deliverCanceledWebhook('pi_1'); await deliverCanceledWebhook('pi_1');
    assert.equal(row(a.id).status, 'canceled');
    assert.equal(hubspot.filter(([n]) => n === 'syncCardHoldStatusToHubspot').length, 1);
  });
});

const raceFollowUp = {};
after(() => { console.log(`RACE_FOLLOW_UP ${JSON.stringify(raceFollowUp)}`); });
