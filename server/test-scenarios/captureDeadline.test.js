// RA-01 Phase 1: Stripe's actual capture deadline (capture_before), through the REAL routes
// (pricing sync -> checkout -> checkout.session.completed webhook -> later events).
//
// In-memory database, simulated Stripe, recorded (never sent) HubSpot calls. Nothing external is
// contacted; no Checkout Session, hold or charge is created anywhere.
//
// The simulated Stripe behaves like the real API: paymentIntents.retrieve returns latest_charge as
// a string id unless the caller asks for expand: ['latest_charge'], in which case it returns the
// Charge object (with payment_method_details.card.capture_before in Unix SECONDS).
import { test, describe, mock, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { makeRpc, cancellationHubspotStubs } from './helpers/cancellationFakes.js';

process.env.HUBSPOT_SYNC_WEBHOOK_SECRET = 'sync-secret-test-only';
process.env.HUBSPOT_CAPTURE_WEBHOOK_SECRET = 'capture-secret-test-only';
process.env.BOOKING_LINK_SECRET = 'booking-link-secret-test-only';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_only';

// ---------- in-memory database ----------
const db = { quotes: [], booking_selections: [], booking_details: [], payment_authorizations: [], shipments: [], booking_cancellations: [] };
let nextId = 1;
// Simulates a database where payment_authorizations_capture_before.sql has not been run yet.
let captureBeforeColumnExists = true;
// Simulates an unrelated database failure on the authorization update.
let failAuthorizationUpdate = false;
// When set, this exact error is returned for an authorization update that includes capture_before
// (an update WITHOUT it would succeed, so a wrong retry is detectable).
let errorWhenDeadlineWritten = null;
// Number of pending -> authorized update attempts reaching the database.
let authorizationUpdateAttempts = 0;
function from(table) {
  const st = { op: null, filters: [], payload: null, returning: false, single: false, order: null };
  const exec = () => {
    const rows = db[table];
    const matched = rows.filter((r) => st.filters.every((f) => f(r)));
    if (st.op === 'insert') { const row = { id: nextId++, created_at: new Date(Date.now() + nextId).toISOString(), ...st.payload }; rows.push(row); return { data: null, error: null }; }
    if (st.op === 'update') {
      if (table === 'payment_authorizations' && st.payload.status === 'authorized') {
        authorizationUpdateAttempts++;
        if (failAuthorizationUpdate) return { data: null, error: { code: '08006', message: 'connection failure' } };
        if (errorWhenDeadlineWritten && 'capture_before' in st.payload) return { data: null, error: { ...errorWhenDeadlineWritten } };
        if (!captureBeforeColumnExists && 'capture_before' in st.payload) {
          return { data: null, error: { code: 'PGRST204', message: "Could not find the 'capture_before' column of 'payment_authorizations' in the schema cache" } };
        }
      }
      matched.forEach((r) => Object.assign(r, st.payload));
      const out = matched.map((r) => ({ ...r }));
      return { data: st.returning ? (st.single ? out[0] ?? null : out) : null, error: null };
    }
    let sorted = matched;
    if (st.order) { const [c, asc] = st.order; sorted = [...matched].sort((x, y) => (x[c] < y[c] ? -1 : x[c] > y[c] ? 1 : 0) * (asc ? 1 : -1)); }
    const out = sorted.map((r) => ({ ...r }));
    return { data: st.single ? out[0] ?? null : out, error: null };
  };
  const b = {
    select() { if (st.op === null) st.op = 'select'; else st.returning = true; return b; },
    update(p) { st.op = 'update'; st.payload = p; return b; },
    insert(p) { st.op = 'insert'; st.payload = p; return b; },
    eq(c, v) { st.filters.push((r) => r[c] === v); return b; },
    in(c, a) { st.filters.push((r) => a.includes(r[c])); return b; },
    order(c, o) { st.order = [c, o?.ascending !== false]; return b; }, limit() { return b; },
    maybeSingle() { st.single = true; return b; }, single() { st.single = true; return b; },
    then(res, rej) { return Promise.resolve().then(exec).then(res, rej); },
  };
  return b;
}

// ---------- simulated Stripe ----------
const sessions = [];
const pis = new Map();      // PaymentIntents (latest_charge stored as a charge id)
const charges = new Map();  // Charges by id
const stripeCalls = [];
// When set, retrieve ignores expand (simulates an API/library that did not expand the charge).
let ignoreExpand = false;
const fakeStripe = {
  checkout: {
    sessions: {
      async create(params, opts) { const s = { id: `cs_${sessions.length + 1}`, url: `https://checkout.invalid/${sessions.length + 1}`, payment_intent: null, livemode: false, params, opts }; sessions.push(s); return s; },
      async expire() { return {}; },
    },
  },
  paymentIntents: {
    async retrieve(id, params) {
      stripeCalls.push(['retrieve', id, params]);
      const pi = { ...pis.get(id) };
      if (!ignoreExpand && params?.expand?.includes('latest_charge') && pi.latest_charge) {
        pi.latest_charge = structuredClone(charges.get(pi.latest_charge));
      }
      return pi;
    },
    async capture(id, { amount_to_capture } = {}) {
      stripeCalls.push(['capture', id, amount_to_capture]);
      const pi = pis.get(id);
      if (!pi || pi.status !== 'requires_capture') throw Object.assign(new Error(`cannot capture: ${pi?.status}`), { type: 'StripeInvalidRequestError' });
      pi.status = 'succeeded'; pi.amount_received = amount_to_capture ?? pi.amount;
      return { ...pi };
    },
    async cancel(id, opts = {}) {
      stripeCalls.push(['cancel', id]);
      const pi = pis.get(id);
      pi.status = 'canceled'; pi.cancellation_reason = opts.cancellation_reason ?? 'requested_by_customer';
      return { ...pi };
    },
  },
  webhooks: { constructEvent: (b) => JSON.parse(b.toString()) },
};

// ---------- HubSpot (recorded, never sent) ----------
const hubspot = [];
const hs = (name) => async (...args) => { hubspot.push([name, ...args]); return null; };

const realStripeClient = await import('../utils/stripeClient.js?real-for-tests');
mock.module('../supabaseClient.js', { exports: { default: { from, rpc: makeRpc(db) } } });
mock.module('../utils/stripeClient.js', { exports: { getStripeClient: () => fakeStripe, getStripeEnvironment: () => 'test', isAmbiguousStripeError: realStripeClient.isAmbiguousStripeError, validateStripeKeyEnvironment: realStripeClient.validateStripeKeyEnvironment } });
mock.module('../utils/hubspotTickets.js', {
  exports: {
    finalizeCaptureOutcome: hs('finalizeCaptureOutcome'), syncCardHoldStatusToHubspot: hs('syncCardHoldStatusToHubspot'),
    resolveTicketId: hs('resolveTicketId'), getLatestTrackingStatusFromHubspot: hs('getLatestTrackingStatusFromHubspot'),
    syncBookingDetailsToHubspot: hs('syncBookingDetailsToHubspot'), syncSelectedPackageToHubspot: hs('syncSelectedPackageToHubspot'),
    selectLatestPropertyHistoryEntry: () => null, formatPoc: () => '', toHubspotDateMillis: () => null,
    ...cancellationHubspotStubs(hs('cancellationStub')),
  },
});
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: async () => null } });
mock.module('../notifications/adminAlerts.js', { exports: { sendRouteChangeReviewAlert: async () => null } });
mock.module('../routes/shipmentsRouter.js', { exports: { default: express.Router(), ALLOWED_STATUSES: [] } });

const { default: hubspotSyncRouter } = await import('../routes/hubspotSyncRouter.js');
const { default: bookingRouter } = await import('../routes/bookingRouter.js');
const { default: stripeWebhookRouter } = await import('../routes/stripeWebhookRouter.js');
const { generateBookingToken } = await import('../utils/bookingLinks.js');

const app = express();
app.use('/api/stripe', stripeWebhookRouter);
app.use(express.json());
app.use('/book', bookingRouter);
app.use('/api/integrations', hubspotSyncRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

// ---------- helpers ----------
const REF = 'RA-100400';
const DAY = 24 * 60 * 60;
const nowS = () => Math.floor(Date.now() / 1000);
let syncClock = Date.parse('2026-12-01T10:00:00Z');
const token = generateBookingToken(REF);
const post = async (path, body, headers = {}) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const sync = () => post('/api/integrations/hubspot-pricing', {
  quote_number: REF, hs_lastmodifieddate: new Date((syncClock += 60000)).toISOString(), cd_pricing_status: 'Approved',
  gold_package__total_price: '1850', silver_package__total_price: '1650', silver_package__paid_to_ra: '420', silver_package__paid_to_carrier: '1230',
}, { 'X-Webhook-Secret': process.env.HUBSPOT_SYNC_WEBHOOK_SECRET });
const webhook = (type, object) => fetch(base + '/api/stripe/webhook', {
  method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': 'simulated' },
  body: JSON.stringify({ id: 'evt_' + Math.random(), livemode: false, type, data: { object } }),
});
const auths = () => db.payment_authorizations;
const retrieves = () => stripeCalls.filter((c) => c[0] === 'retrieve');

// A card charge as Stripe returns it, including fields that must never be logged.
function cardCharge(id, captureBefore) {
  const card = { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030, fingerprint: 'fp_SECRET_FINGERPRINT', network: 'visa' };
  if (captureBefore !== undefined) card.capture_before = captureBefore;
  return { id, object: 'charge', billing_details: { email: 'customer-private@example.com', name: 'Private Customer' }, payment_method_details: { type: 'card', card } };
}

/** Selects a package, completes details, creates the real checkout session; returns it. */
async function checkout(pkg) {
  await sync();
  db.booking_selections.push({ reference_id: REF, package: pkg });
  db.booking_details.push({ reference_id: REF, status: 'ready_for_payment', pending_customer_confirmation: false });
  const r = await post('/book/api/create-checkout-session-by-token', { token });
  assert.equal(r.status, 200, 'checkout session created');
  return sessions.at(-1);
}
/** The customer completes Stripe Checkout; Stripe now holds the authorization. */
function stripeAuthorizes(session, piId, charge) {
  if (charge) charges.set(charge.id, charge);
  pis.set(piId, { id: piId, status: 'requires_capture', amount: session.params.line_items[0].price_data.unit_amount, metadata: { reference_id: REF }, latest_charge: charge ? charge.id : null });
}
const completed = (session, piId) => webhook('checkout.session.completed', { id: session.id, client_reference_id: REF, payment_intent: piId, metadata: { reference_id: REF } });
const msBetween = (iso, refS) => Date.parse(iso) - refS * 1000;

// Records console output so tests can assert nothing sensitive is logged.
const logged = [];
const originals = {};
for (const k of ['log', 'warn', 'error', 'info']) { originals[k] = console[k]; console[k] = (...a) => { logged.push(a.map(String).join(' ')); }; }
after(() => { for (const k of Object.keys(originals)) console[k] = originals[k]; });

beforeEach(() => {
  for (const t of Object.keys(db)) db[t].length = 0;
  sessions.length = 0; pis.clear(); charges.clear(); stripeCalls.length = 0; hubspot.length = 0; logged.length = 0;
  captureBeforeColumnExists = true; failAuthorizationUpdate = false; ignoreExpand = false;
  errorWhenDeadlineWritten = null; authorizationUpdateAttempts = 0;
  db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_synced_at: null, pricing_status: null, website_tracking_status: 'Carrier Assigned' });
});

// ---------- scenarios ----------
describe('recording Stripe\'s actual capture deadline', () => {
  test('Gold: valid deadline recorded exactly (UTC), estimate unchanged, one expanded retrieve', async () => {
    const session = await checkout('gold');
    const deadline = nowS() + 6 * DAY + 7 * 3600;
    stripeAuthorizes(session, 'pi_g', cardCharge('ch_g', deadline));
    assert.equal((await completed(session, 'pi_g')).status, 200);

    const a = auths()[0];
    assert.equal(a.status, 'authorized');
    assert.equal(a.package, 'gold');
    assert.equal(a.amount_cents, 185000, 'Gold amount unchanged');
    assert.equal(a.capture_before, new Date(deadline * 1000).toISOString());
    assert.ok(a.capture_before.endsWith('Z'), 'stored as UTC');
    assert.equal(Date.parse(a.expires_at_estimate) - Date.parse(a.authorized_at), 7 * DAY * 1000, 'existing 7-day estimate unchanged');
    assert.deepEqual(retrieves().map((c) => c[2]), [{ expand: ['latest_charge'] }], 'exactly one Stripe retrieve, with the charge expanded');
    assert.equal(stripeCalls.length, 1, 'no other Stripe request');
    assert.equal(db.booking_details[0].status, 'payment_authorized');
    assert.ok(hubspot.some(([n, , s]) => n === 'syncCardHoldStatusToHubspot' && s === 'Authorized'));
  });

  test('Silver: valid deadline recorded, Silver amount unchanged', async () => {
    const session = await checkout('silver');
    const deadline = nowS() + 7 * DAY;
    stripeAuthorizes(session, 'pi_s', cardCharge('ch_s', deadline));
    await completed(session, 'pi_s');
    const a = auths()[0];
    assert.equal(a.status, 'authorized');
    assert.equal(a.package, 'silver');
    assert.equal(a.amount_cents, 42000, 'Silver amount payable to Road America unchanged');
    assert.equal(a.capture_before, new Date(deadline * 1000).toISOString());
  });

  test('deadline shorter than seven days is recorded as reported, not the estimate', async () => {
    const session = await checkout('gold');
    const deadline = nowS() + 2 * DAY;
    stripeAuthorizes(session, 'pi_short', cardCharge('ch_short', deadline));
    await completed(session, 'pi_short');
    const a = auths()[0];
    assert.equal(msBetween(a.capture_before, deadline), 0);
    assert.ok(Date.parse(a.capture_before) < Date.parse(a.expires_at_estimate), 'earlier than the 7-day estimate');
  });

  test('deadline longer than seven days is recorded as reported', async () => {
    const session = await checkout('silver');
    const deadline = nowS() + 30 * DAY;
    stripeAuthorizes(session, 'pi_long', cardCharge('ch_long', deadline));
    await completed(session, 'pi_long');
    const a = auths()[0];
    assert.equal(msBetween(a.capture_before, deadline), 0);
    assert.ok(Date.parse(a.capture_before) > Date.parse(a.expires_at_estimate), 'later than the 7-day estimate');
  });

  test('capture_before missing: authorization recorded normally, deadline left null (no estimate)', async () => {
    const session = await checkout('gold');
    stripeAuthorizes(session, 'pi_m', cardCharge('ch_m', undefined));
    assert.equal((await completed(session, 'pi_m')).status, 200);
    const a = auths()[0];
    assert.equal(a.status, 'authorized');
    assert.ok(!a.capture_before, 'left null');
    assert.ok(a.expires_at_estimate, 'estimate still set as before');
    assert.equal(db.booking_details[0].status, 'payment_authorized');
    assert.ok(logged.some((l) => l.includes('not recorded') && l.includes('not_provided')));
  });

  test('latest_charge not expanded (string id) or absent: authorization recorded, deadline null', async () => {
    const s1 = await checkout('gold');
    ignoreExpand = true;
    stripeAuthorizes(s1, 'pi_u', cardCharge('ch_u', nowS() + 7 * DAY));
    assert.equal((await completed(s1, 'pi_u')).status, 200);
    assert.equal(auths()[0].status, 'authorized');
    assert.ok(!auths()[0].capture_before);
    assert.ok(logged.some((l) => l.includes('charge_not_expanded')));

    // No charge at all on the PaymentIntent.
    for (const t of Object.keys(db)) db[t].length = 0;
    sessions.length = 0; ignoreExpand = false;
    db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_status: null });
    const s2 = await checkout('silver');
    stripeAuthorizes(s2, 'pi_n', null);
    assert.equal((await completed(s2, 'pi_n')).status, 200);
    assert.equal(auths()[0].status, 'authorized');
    assert.ok(!auths()[0].capture_before);
  });

  test('invalid timestamp values: authorization recorded, deadline null', async () => {
    const now = nowS();
    const bad = [String(now + DAY), now + DAY + 0.25, 0, -5, (now + 7 * DAY) * 1000, now - 10 * DAY, now + 500 * DAY, NaN];
    for (const [i, value] of bad.entries()) {
      for (const t of Object.keys(db)) db[t].length = 0;
      sessions.length = 0;
      db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_status: null });
      const session = await checkout(i % 2 ? 'gold' : 'silver');
      stripeAuthorizes(session, `pi_bad_${i}`, cardCharge(`ch_bad_${i}`, value));
      assert.equal((await completed(session, `pi_bad_${i}`)).status, 200, `value ${String(value)}`);
      assert.equal(auths()[0].status, 'authorized', `value ${String(value)}`);
      assert.ok(!auths()[0].capture_before, `value ${String(value)} must not be stored`);
    }
  });

  test('duplicate webhook delivery: no second write, deadline unchanged, still one authorization', async () => {
    const session = await checkout('gold');
    const deadline = nowS() + 7 * DAY;
    stripeAuthorizes(session, 'pi_d', cardCharge('ch_d', deadline));
    await completed(session, 'pi_d');
    const first = { ...auths()[0] };
    assert.equal((await completed(session, 'pi_d')).status, 200);
    assert.equal((await completed(session, 'pi_d')).status, 200);
    assert.equal(auths().length, 1);
    assert.deepEqual(auths()[0], first, 'row identical after redelivery');
    assert.equal(retrieves().length, 3, 'one retrieve per delivery, as before');
  });

  test('a recorded deadline is never overwritten by a later delivery (null or a different value)', async () => {
    const session = await checkout('silver');
    const deadline = nowS() + 7 * DAY;
    stripeAuthorizes(session, 'pi_p', cardCharge('ch_p', deadline));
    await completed(session, 'pi_p');
    const recorded = auths()[0].capture_before;

    // Redelivery where Stripe's charge no longer shows the deadline.
    charges.set('ch_p', cardCharge('ch_p', undefined));
    await completed(session, 'pi_p');
    assert.equal(auths()[0].capture_before, recorded, 'not overwritten with null');

    // Redelivery where the charge is not expanded.
    ignoreExpand = true;
    await completed(session, 'pi_p');
    assert.equal(auths()[0].capture_before, recorded, 'not overwritten when unexpanded');

    // Redelivery with a different value.
    ignoreExpand = false;
    charges.set('ch_p', cardCharge('ch_p', deadline + DAY));
    await completed(session, 'pi_p');
    assert.equal(auths()[0].capture_before, recorded, 'first recorded deadline kept');
  });

  test('column not yet migrated: authorization still recorded (without the deadline)', async () => {
    captureBeforeColumnExists = false;
    const session = await checkout('gold');
    stripeAuthorizes(session, 'pi_c', cardCharge('ch_c', nowS() + 7 * DAY));
    assert.equal((await completed(session, 'pi_c')).status, 200);
    const a = auths()[0];
    assert.equal(a.status, 'authorized');
    assert.ok(!('capture_before' in a));
    assert.ok(a.expires_at_estimate);
    assert.equal(db.booking_details[0].status, 'payment_authorized');
    assert.ok(logged.some((l) => l.includes('capture_before column is missing')));
  });

  test('an unrelated database error is not hidden: webhook returns 500 so Stripe retries, as before', async () => {
    failAuthorizationUpdate = true;
    const session = await checkout('gold');
    stripeAuthorizes(session, 'pi_e', cardCharge('ch_e', nowS() + 7 * DAY));
    assert.equal((await completed(session, 'pi_e')).status, 500);
    assert.equal(auths()[0].status, 'pending');
    assert.equal(authorizationUpdateAttempts, 1, 'no retry');
  });
});

describe('missing-column fallback runs only for a genuinely missing capture_before column', () => {
  const PG_MISSING = { code: '42703', message: 'column "capture_before" of relation "payment_authorizations" does not exist', details: null, hint: null };
  const PGRST = (column, extra = {}) => ({ code: 'PGRST204', message: `Could not find the '${column}' column of 'payment_authorizations' in the schema cache`, details: null, hint: null, ...extra });

  async function attempt(error) {
    errorWhenDeadlineWritten = error;
    const session = await checkout('gold');
    stripeAuthorizes(session, 'pi_f', cardCharge('ch_f', nowS() + 7 * DAY));
    return (await completed(session, 'pi_f')).status;
  }

  test('genuine missing column, PostgREST PGRST204: one retry without the deadline, authorization recorded', async () => {
    assert.equal(await attempt(PGRST('capture_before')), 200);
    assert.equal(auths()[0].status, 'authorized');
    assert.ok(!('capture_before' in auths()[0]));
    assert.equal(authorizationUpdateAttempts, 2, 'original attempt plus exactly one retry');
  });

  test('genuine missing column, Postgres 42703: one retry without the deadline, authorization recorded', async () => {
    assert.equal(await attempt(PG_MISSING), 200);
    assert.equal(auths()[0].status, 'authorized');
    assert.equal(authorizationUpdateAttempts, 2);
  });

  test('unrelated missing column whose hint mentions capture_before: propagates (500), no retry', async () => {
    assert.equal(await attempt(PGRST('captured_amount', { hint: "Perhaps you meant the 'capture_before' column of 'payment_authorizations'." })), 500);
    assert.equal(auths()[0].status, 'pending', 'not recorded by a wrong fallback');
    assert.equal(authorizationUpdateAttempts, 1, 'no retry');
  });

  test('unrelated missing column whose details mention capture_before (42703): propagates, no retry', async () => {
    assert.equal(await attempt({ code: '42703', message: 'column "captured_at" does not exist', details: 'capture_before', hint: 'Perhaps you meant "capture_before".' }), 500);
    assert.equal(auths()[0].status, 'pending');
    assert.equal(authorizationUpdateAttempts, 1);
  });

  test('unrelated column named capture_before_backup: propagates for both codes, no retry', async () => {
    assert.equal(await attempt(PGRST('capture_before_backup')), 500);
    assert.equal(auths()[0].status, 'pending');
    assert.equal(authorizationUpdateAttempts, 1);

    for (const t of Object.keys(db)) db[t].length = 0;
    sessions.length = 0; authorizationUpdateAttempts = 0;
    db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_status: null });
    assert.equal(await attempt({ code: '42703', message: 'column "capture_before_backup" of relation "payment_authorizations" does not exist' }), 500);
    assert.equal(auths()[0].status, 'pending');
    assert.equal(authorizationUpdateAttempts, 1);
  });

  test('capture_before missing from another table: propagates for both codes, no retry', async () => {
    const errors = [
      { code: 'PGRST204', message: "Could not find the 'capture_before' column of 'other_table' in the schema cache" },
      { code: '42703', message: 'column "capture_before" of relation "other_table" does not exist' },
    ];
    for (const error of errors) {
      for (const t of Object.keys(db)) db[t].length = 0;
      sessions.length = 0; authorizationUpdateAttempts = 0;
      db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_status: null });
      assert.equal(await attempt(error), 500, error.code);
      assert.equal(auths()[0].status, 'pending', error.code);
      assert.equal(authorizationUpdateAttempts, 1, `${error.code}: no retry`);
    }
  });

  test('Postgres 42703 without a relation name: still the genuine fallback', async () => {
    assert.equal(await attempt({ code: '42703', message: 'column "capture_before" does not exist' }), 200);
    assert.equal(auths()[0].status, 'authorized');
    assert.equal(authorizationUpdateAttempts, 2);
  });

  test('unrelated database errors on the deadline write propagate, no retry', async () => {
    const errors = [
      { code: '23505', message: 'duplicate key value violates unique constraint "payment_authorizations_active_reference_idx"' },
      { code: '42501', message: 'permission denied for table payment_authorizations' },
      { code: '57014', message: 'canceling statement due to statement timeout' },
    ];
    for (const error of errors) {
      for (const t of Object.keys(db)) db[t].length = 0;
      sessions.length = 0; authorizationUpdateAttempts = 0;
      db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_status: null });
      assert.equal(await attempt(error), 500, error.code);
      assert.equal(auths()[0].status, 'pending', error.code);
      assert.equal(authorizationUpdateAttempts, 1, `${error.code}: no retry`);
    }
  });

  test('nothing sensitive is logged (card details, customer data, Stripe objects)', async () => {
    const session = await checkout('gold');
    stripeAuthorizes(session, 'pi_l', cardCharge('ch_l', 'not-a-number'));
    await completed(session, 'pi_l');
    const s2 = sessions.at(-1);
    await completed(s2, 'pi_l'); // duplicate path logs too
    const all = logged.join('\n');
    for (const secret of ['4242', 'fp_SECRET_FINGERPRINT', 'customer-private@example.com', 'Private Customer', 'payment_method_details', 'exp_year', 'not-a-number']) {
      assert.ok(!all.includes(secret), `log must not contain ${secret}`);
    }
  });
});

describe('existing behavior is unchanged when a deadline is recorded', () => {
  test('expiry: recorded as expired, deadline kept for the record, booking unlocked, HubSpot Not Authorized', async () => {
    const session = await checkout('gold');
    const deadline = nowS() + 7 * DAY;
    stripeAuthorizes(session, 'pi_x', cardCharge('ch_x', deadline));
    await completed(session, 'pi_x');
    pis.get('pi_x').status = 'canceled'; pis.get('pi_x').cancellation_reason = 'automatic';
    await webhook('payment_intent.canceled', { ...pis.get('pi_x'), latest_charge: 'ch_x' });
    const a = auths()[0];
    assert.equal(a.status, 'expired');
    assert.equal(a.capture_before, new Date(deadline * 1000).toISOString());
    assert.equal(db.booking_details[0].status, 'ready_for_payment');
    assert.ok(hubspot.some(([n, , s]) => n === 'syncCardHoldStatusToHubspot' && s === 'Not Authorized'));
  });

  test('renewal after expiry: new authorization gets its own deadline; the old row keeps its own', async () => {
    const s1 = await checkout('gold');
    const d1 = nowS() + 7 * DAY;
    stripeAuthorizes(s1, 'pi_r1', cardCharge('ch_r1', d1));
    await completed(s1, 'pi_r1');
    pis.get('pi_r1').status = 'canceled'; pis.get('pi_r1').cancellation_reason = 'automatic';
    await webhook('payment_intent.canceled', { ...pis.get('pi_r1') });

    const r = await post('/book/api/create-checkout-session-by-token', { token });
    assert.equal(r.status, 200, 'renewal checkout allowed');
    const s2 = sessions.at(-1);
    const d2 = nowS() + 5 * DAY;
    stripeAuthorizes(s2, 'pi_r2', cardCharge('ch_r2', d2));
    await completed(s2, 'pi_r2');
    assert.equal(auths()[0].status, 'expired');
    assert.equal(auths()[0].capture_before, new Date(d1 * 1000).toISOString());
    assert.equal(auths()[1].status, 'authorized');
    assert.equal(auths()[1].amount_cents, 185000, 'Gold renewal keeps the accepted amount');
    assert.equal(auths()[1].capture_before, new Date(d2 * 1000).toISOString());
  });

  test('capture: captures exactly the authorized amount; the deadline does not affect eligibility', async () => {
    const session = await checkout('silver');
    stripeAuthorizes(session, 'pi_cap', cardCharge('ch_cap', nowS() + 7 * DAY));
    await completed(session, 'pi_cap');
    const res = await post('/api/integrations/hubspot-capture-request', { quote_number: REF, ticket_id: 'T-1' }, { 'X-Webhook-Secret': process.env.HUBSPOT_CAPTURE_WEBHOOK_SECRET });
    assert.equal(res.status, 200);
    assert.equal(res.body.result, 'captured');
    assert.deepEqual(stripeCalls.filter((c) => c[0] === 'capture').map((c) => c[2]), [42000]);
    assert.equal(auths()[0].status, 'captured');
  });

  test('capture without a recorded deadline behaves exactly as before', async () => {
    const session = await checkout('gold');
    stripeAuthorizes(session, 'pi_cap2', cardCharge('ch_cap2', undefined));
    await completed(session, 'pi_cap2');
    const res = await post('/api/integrations/hubspot-capture-request', { quote_number: REF, ticket_id: 'T-1' }, { 'X-Webhook-Secret': process.env.HUBSPOT_CAPTURE_WEBHOOK_SECRET });
    assert.equal(res.body.result, 'captured');
    assert.equal(auths()[0].captured_amount_cents, 185000);
  });

  test('cancellation release: hold released through the existing flow, deadline untouched', async () => {
    const session = await checkout('gold');
    const deadline = nowS() + 7 * DAY;
    stripeAuthorizes(session, 'pi_cn', cardCharge('ch_cn', deadline));
    await completed(session, 'pi_cn');
    await fakeStripe.paymentIntents.cancel('pi_cn');
    await webhook('payment_intent.canceled', { ...pis.get('pi_cn') });
    assert.equal(auths()[0].status, 'canceled');
    assert.equal(auths()[0].capture_before, new Date(deadline * 1000).toISOString());
    assert.equal(db.booking_details[0].status, 'ready_for_payment');
  });
});
