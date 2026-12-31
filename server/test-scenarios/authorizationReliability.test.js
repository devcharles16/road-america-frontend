// RA-01 Phase 2B: authorization lifecycle corrections, through the REAL routes
// (pricing sync -> checkout -> Stripe webhooks -> renewal checkout).
//
//   1. Expiry classification: Stripe's explicit 'expired' cancellation reason is an expiry.
//   3. Checkout idempotency: a renewal never gets an earlier, finished Checkout Session back.
//
// In-memory database that enforces the two production unique constraints on
// payment_authorizations (stripe_checkout_session_id, and the partial index
// payment_authorizations_active_reference_idx from booking_cancellations_setup.sql), and a
// simulated Stripe that honours idempotency keys the way the real API does: the same key with the
// same parameters replays the first response, the same key with different parameters is refused
// (StripeIdempotencyError), and a key still in flight is refused (idempotency_key_in_use).
// All data is synthetic. Nothing external is contacted; no session, hold or charge is created.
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
// Production definition (booking_cancellations_setup.sql) plus 'amount_mismatch', as widened by
// payment_authorizations_amount_mismatch_index.sql. withoutMismatchIndex simulates a database
// where that migration has not run.
const PRE_MIGRATION_INDEX_STATUSES = ['pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain'];
let withoutMismatchIndex = false;
const ACTIVE_INDEX = {
  includes: (s) => PRE_MIGRATION_INDEX_STATUSES.includes(s) || (!withoutMismatchIndex && s === 'amount_mismatch'),
};
const ACTIVE_INDEX_STATUSES = ACTIVE_INDEX;
function uniqueViolation(row, table) {
  if (table !== 'payment_authorizations') return null;
  const others = db.payment_authorizations.filter((r) => r !== row);
  if (row.stripe_checkout_session_id && others.some((r) => r.stripe_checkout_session_id === row.stripe_checkout_session_id)) {
    return { code: '23505', message: 'duplicate key value violates unique constraint "payment_authorizations_stripe_checkout_session_id_key"' };
  }
  if (ACTIVE_INDEX_STATUSES.includes(row.status) && others.some((r) => r.reference_id === row.reference_id && ACTIVE_INDEX_STATUSES.includes(r.status))) {
    return { code: '23505', message: 'duplicate key value violates unique constraint "payment_authorizations_active_reference_idx"' };
  }
  return null;
}
function from(table) {
  const st = { op: null, filters: [], payload: null, returning: false, single: false, order: null };
  const exec = () => {
    const rows = db[table];
    const matched = rows.filter((r) => st.filters.every((f) => f(r)));
    if (st.op === 'insert') {
      const row = { id: nextId++, created_at: new Date(Date.now() + nextId).toISOString(), ...st.payload };
      const violation = uniqueViolation(row, table);
      if (violation) return { data: null, error: violation };
      rows.push(row);
      return { data: null, error: null };
    }
    if (st.op === 'update') {
      if (table === 'payment_authorizations' && ACTIVE_INDEX_STATUSES.includes(st.payload.status)) {
        for (const r of matched) {
          if (db.payment_authorizations.some((o) => o !== r && o.reference_id === r.reference_id && ACTIVE_INDEX_STATUSES.includes(o.status))) {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "payment_authorizations_active_reference_idx"' } };
          }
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

// ---------- simulated Stripe (honours idempotency keys) ----------
const sessions = [];               // every Checkout Session actually created
const idempotency = new Map();     // key -> { body, response }
const inFlight = new Set();
const pis = new Map();
const charges = new Map();
const stripeCalls = [];
// When set, the first create waits until a second create for the same key has arrived.
let holdFirstCreateForConcurrency = false;
// When set, paymentIntents.retrieve fails (Stripe unreachable).
let retrieveFails = false;
// When set, runs (once) just before a Checkout Session is created.
let beforeCreate = null;
let releaseHeldCreate = null;
const fakeStripe = {
  checkout: {
    sessions: {
      async create(params, opts = {}) {
        const key = opts.idempotencyKey;
        stripeCalls.push(['sessions.create', key]);
        if (beforeCreate) { const hook = beforeCreate; beforeCreate = null; await hook(); }
        assert.ok(key, 'checkout must always send an idempotency key');
        const body = JSON.stringify(params);
        if (inFlight.has(key)) {
          releaseHeldCreate?.();
          throw Object.assign(new Error('There is currently another in-progress request using this Idempotent Key.'), { type: 'StripeAPIError', code: 'idempotency_key_in_use', statusCode: 409 });
        }
        const seen = idempotency.get(key);
        if (seen) {
          if (seen.body !== body) {
            throw Object.assign(new Error('Keys for idempotent requests can only be used with the same parameters they were first used with.'), { type: 'StripeIdempotencyError', rawType: 'idempotency_error', statusCode: 400 });
          }
          return { ...seen.response }; // replay of the original response
        }
        inFlight.add(key);
        try {
          if (holdFirstCreateForConcurrency) {
            await new Promise((resolve) => { releaseHeldCreate = resolve; setTimeout(resolve, 1000); });
          }
          const s = { id: `cs_${sessions.length + 1}`, url: `https://checkout.invalid/${sessions.length + 1}`, status: 'open', payment_intent: null, livemode: false, params, idempotencyKey: key };
          sessions.push(s);
          idempotency.set(key, { body, response: { ...s } });
          return { ...s };
        } finally {
          inFlight.delete(key);
        }
      },
      async expire(id) {
        stripeCalls.push(['sessions.expire', id]);
        const s = sessions.find((x) => x.id === id);
        // Stripe: "A Checkout Session can be expired when it is in one of these statuses: open".
        if (!s || s.status !== 'open') throw Object.assign(new Error(`session is ${s?.status}`), { type: 'StripeInvalidRequestError' });
        s.status = 'expired';
        return { ...s };
      },
      async retrieve(id) {
        stripeCalls.push(['sessions.retrieve', id]);
        return { ...sessions.find((x) => x.id === id) };
      },
    },
  },
  paymentIntents: {
    async retrieve(id, params) {
      stripeCalls.push(['retrieve', id]);
      if (retrieveFails) throw Object.assign(new Error('Stripe unreachable'), { type: 'StripeConnectionError' });
      const pi = { ...pis.get(id) };
      if (params?.expand?.includes('latest_charge') && pi.latest_charge) pi.latest_charge = structuredClone(charges.get(pi.latest_charge));
      return pi;
    },
    async capture(id) { stripeCalls.push(['capture', id]); throw new Error('capture is not part of these scenarios'); },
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
// Synthetic reference. The expiry scenario reproduces the December 2026 production finding (a
// Silver booking, $51.81 payable to Road America, Stripe reason 'expired') without real data.
const REF = 'RA-900317';
const DAY = 24 * 60 * 60;
const nowS = () => Math.floor(Date.now() / 1000);
let syncClock = Date.parse('2026-12-01T10:00:00Z');
const token = generateBookingToken(REF);
const post = async (path, body, headers = {}) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const PRICES = { gold: '1850', silverTotal: '515.89', silverToRa: '51.81', silverToCarrier: '464.08' };
const sync = (p = {}) => {
  const x = { ...PRICES, ...p };
  return post('/api/integrations/hubspot-pricing', {
    quote_number: REF, hs_lastmodifieddate: new Date((syncClock += 60000)).toISOString(), cd_pricing_status: 'Approved',
    gold_package__total_price: x.gold, silver_package__total_price: x.silverTotal, silver_package__paid_to_ra: x.silverToRa, silver_package__paid_to_carrier: x.silverToCarrier,
  }, { 'X-Webhook-Secret': process.env.HUBSPOT_SYNC_WEBHOOK_SECRET });
};
const webhook = (type, object) => fetch(base + '/api/stripe/webhook', {
  method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': 'simulated' },
  body: JSON.stringify({ id: 'evt_' + Math.random(), livemode: false, type, data: { object } }),
});
const auths = () => db.payment_authorizations;
const booking = () => db.booking_details.find((b) => b.reference_id === REF);
const created = () => stripeCalls.filter((c) => c[0] === 'sessions.create');
const startCheckout = (body = {}) => post('/book/api/create-checkout-session-by-token', { token, ...body });

/** Approved pricing, a confirmed package and booking details ready for payment. */
async function readyBooking(pkg) {
  assert.equal((await sync()).status, 200);
  db.booking_selections.push({ reference_id: REF, package: pkg });
  db.booking_details.push({ reference_id: REF, status: 'ready_for_payment', pending_customer_confirmation: false });
}
function cardCharge(id, captureBefore) {
  return { id, object: 'charge', payment_method_details: { type: 'card', card: { brand: 'visa', last4: '4242', capture_before: captureBefore } } };
}
/** The customer completes the Checkout Session; Stripe holds the amount; the webhook records it. */
async function authorize(sessionId, piId, captureBefore = nowS() + 7 * DAY) {
  const s = sessions.find((x) => x.id === sessionId);
  charges.set(`ch_${piId}`, cardCharge(`ch_${piId}`, captureBefore));
  pis.set(piId, { id: piId, status: 'requires_capture', amount: s.params.line_items[0].price_data.unit_amount, metadata: { reference_id: REF }, latest_charge: `ch_${piId}` });
  s.status = 'complete'; s.payment_intent = piId;
  assert.equal((await webhook('checkout.session.completed', { id: s.id, client_reference_id: REF, payment_intent: piId, metadata: { reference_id: REF } })).status, 200);
}
/** Stripe ends the hold with the given cancellation_reason and sends payment_intent.canceled. */
async function stripeEndsHold(piId, reason) {
  const pi = pis.get(piId);
  pi.status = 'canceled'; pi.cancellation_reason = reason;
  assert.equal((await webhook('payment_intent.canceled', { ...pi })).status, 200);
}
const rowFor = (piId) => auths().find((r) => r.stripe_payment_intent_id === piId);
const cardHoldWrites = () => hubspot.filter(([n]) => n === 'syncCardHoldStatusToHubspot').map(([, ref, s]) => [ref, s]);

beforeEach(() => {
  for (const t of Object.keys(db)) db[t].length = 0;
  sessions.length = 0; idempotency.clear(); inFlight.clear(); pis.clear(); charges.clear();
  stripeCalls.length = 0; hubspot.length = 0;
  holdFirstCreateForConcurrency = false; releaseHeldCreate = null;
  retrieveFails = false; beforeCreate = null; withoutMismatchIndex = false;
  db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_synced_at: null, pricing_status: null, website_tracking_status: null });
});

// ---------- 1. expiry classification (webhook) ----------
describe('Phase 2B: Stripe cancellation reasons in the webhook', () => {
  test('production finding reproduced: explicit "expired" reason is recorded as expired, not canceled', async () => {
    await readyBooking('silver');
    const r = await startCheckout();
    assert.equal(r.status, 200);
    await authorize('cs_1', 'pi_exp');
    const row = rowFor('pi_exp');
    assert.equal(row.status, 'authorized');
    assert.equal(row.amount_cents, 5181, 'Silver: $51.81 payable to Road America');
    assert.equal(booking().status, 'payment_authorized');

    await stripeEndsHold('pi_exp', 'expired');
    assert.equal(row.status, 'expired', 'classified as an expiry');
    assert.equal(row.status_reason, 'expired', "Stripe's original reason preserved");
    assert.ok(row.canceled_at, 'end time recorded');
    assert.equal(booking().status, 'ready_for_payment', 'booking unlocked for renewal, details kept');
    assert.deepEqual(cardHoldWrites(), [[REF, 'Authorized'], [REF, 'Not Authorized']], 'HubSpot sync unchanged');
    assert.equal(db.booking_cancellations.length, 0, 'an expiry never becomes a shipment cancellation');
    assert.ok(!stripeCalls.some((c) => c[0] === 'cancel'), 'nothing released by us');
  });

  test('existing handling of "automatic" is unchanged: recorded as expired', async () => {
    await readyBooking('gold');
    await startCheckout();
    await authorize('cs_1', 'pi_auto');
    await stripeEndsHold('pi_auto', 'automatic');
    const row = rowFor('pi_auto');
    assert.equal(row.status, 'expired');
    assert.equal(row.status_reason, 'automatic');
    assert.equal(booking().status, 'ready_for_payment');
  });

  test('customer-requested cancellation ("requested_by_customer") stays canceled, reason preserved', async () => {
    await readyBooking('gold');
    await startCheckout();
    await authorize('cs_1', 'pi_req');
    await stripeEndsHold('pi_req', 'requested_by_customer');
    const row = rowFor('pi_req');
    assert.equal(row.status, 'canceled');
    assert.equal(row.status_reason, 'requested_by_customer');
    assert.equal(booking().status, 'ready_for_payment');
    assert.deepEqual(cardHoldWrites().at(-1), [REF, 'Not Authorized']);
  });

  test('other user-provided reasons ("duplicate", "abandoned", "fraudulent") stay canceled', async () => {
    for (const reason of ['duplicate', 'abandoned', 'fraudulent']) {
      for (const t of Object.keys(db)) db[t].length = 0;
      sessions.length = 0; idempotency.clear(); pis.clear();
      db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_synced_at: null, pricing_status: null });
      await readyBooking('gold');
      await startCheckout();
      await authorize('cs_1', `pi_${reason}`);
      await stripeEndsHold(`pi_${reason}`, reason);
      assert.equal(rowFor(`pi_${reason}`).status, 'canceled', reason);
      assert.equal(rowFor(`pi_${reason}`).status_reason, reason, reason);
    }
  });

  test('"expired" on a checkout that never authorized stays failed (no hold was lost)', async () => {
    await readyBooking('gold');
    await startCheckout();
    pis.set('pi_never', { id: 'pi_never', status: 'canceled', cancellation_reason: 'expired', metadata: { reference_id: REF } });
    auths()[0].stripe_payment_intent_id = 'pi_never';
    assert.equal((await webhook('payment_intent.canceled', { ...pis.get('pi_never') })).status, 200);
    assert.equal(auths()[0].status, 'failed');
    assert.equal(cardHoldWrites().length, 0, 'no "Not Authorized" for a hold that never existed');
  });

  test('duplicate delivery of the expiry event changes nothing further', async () => {
    await readyBooking('silver');
    await startCheckout();
    await authorize('cs_1', 'pi_dup');
    await stripeEndsHold('pi_dup', 'expired');
    const before = structuredClone(rowFor('pi_dup'));
    const writes = cardHoldWrites().length;
    assert.equal((await webhook('payment_intent.canceled', { ...pis.get('pi_dup') })).status, 200);
    assert.deepEqual(rowFor('pi_dup'), before);
    assert.equal(cardHoldWrites().length, writes, 'no second HubSpot write');
  });
});

// ---------- 3. checkout idempotency ----------
describe('Phase 2B: checkout idempotency across authorization attempts', () => {
  test('same-attempt retry reuses the key and the Checkout Session (one session, one row)', async () => {
    await readyBooking('gold');
    const a = await startCheckout();
    const b = await startCheckout();
    assert.equal(a.status, 200); assert.equal(b.status, 200);
    assert.equal(b.body.url, a.body.url, 'same session returned');
    assert.equal(sessions.length, 1);
    assert.equal(auths().length, 1);
    const [k1, k2] = created().map((c) => c[1]);
    assert.equal(k1, k2, 'same idempotency key');
    assert.equal(k1, `checkout_${REF}_gold_185000_after_none`, 'first attempt key');
  });

  test('new authorization after expiration: new key, new session, no replay of the finished one', async () => {
    await readyBooking('silver');
    await startCheckout();
    await authorize('cs_1', 'pi_1');
    await stripeEndsHold('pi_1', 'expired');
    const first = rowFor('pi_1');

    const r = await startCheckout();
    assert.equal(r.status, 200);
    assert.equal(sessions.length, 2, 'a genuinely new Checkout Session');
    assert.notEqual(r.body.url, sessions[0].url, 'not the completed session');
    const keys = created().map((c) => c[1]);
    assert.equal(keys[1], `checkout_${REF}_silver_5181_after_${first.id}`);
    assert.notEqual(keys[0], keys[1]);
    assert.deepEqual(auths().map((x) => x.status), ['expired', 'pending']);
    await authorize('cs_2', 'pi_2');
    assert.equal(rowFor('pi_2').status, 'authorized', 'renewal authorized on the same booking');
    assert.equal(booking().status, 'payment_authorized');
  });

  test('before the fix the same renewal would have replayed the finished session (key format check)', async () => {
    // The old key was checkout_<ref>_<pkg>_<amount> for every attempt; with the simulated
    // Stripe a renewal with an unchanged amount would get cs_1 (complete) back. The new key
    // differs per attempt, so this cannot happen.
    await readyBooking('gold');
    await startCheckout();
    await authorize('cs_1', 'pi_1');
    await stripeEndsHold('pi_1', 'automatic');
    await startCheckout();
    const keys = created().map((c) => c[1]);
    assert.ok(keys.every((k) => k.startsWith(`checkout_${REF}_gold_185000_after_`)));
    assert.equal(new Set(keys).size, 2);
  });

  test('new authorization after an eligible release (hold released before assignment)', async () => {
    await readyBooking('gold');
    await startCheckout();
    await authorize('cs_1', 'pi_1');
    await fakeStripe.paymentIntents.cancel('pi_1', { cancellation_reason: 'requested_by_customer' });
    assert.equal((await webhook('payment_intent.canceled', { ...pis.get('pi_1') })).status, 200);
    assert.equal(rowFor('pi_1').status, 'canceled');

    const r = await startCheckout();
    assert.equal(r.status, 200);
    assert.equal(sessions.length, 2);
    assert.equal(r.body.url, sessions[1].url);
    assert.deepEqual(auths().map((x) => x.status), ['canceled', 'pending']);
  });

  test('a later attempt after a failed/expired checkout also gets a new session', async () => {
    await readyBooking('gold');
    await startCheckout();
    assert.equal((await webhook('checkout.session.expired', { id: 'cs_1' })).status, 200);
    assert.equal(auths()[0].status, 'failed');
    const r = await startCheckout();
    assert.equal(r.status, 200);
    assert.equal(sessions.length, 2);
  });

  test('concurrent requests for one attempt: one session, one row, the other is told an attempt is in progress', async () => {
    await readyBooking('gold');
    holdFirstCreateForConcurrency = true;
    const [a, b] = await Promise.all([startCheckout(), startCheckout()]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    const refused = a.status === 409 ? a : b;
    assert.match(refused.body.error, /already in progress/);
    assert.equal(sessions.length, 1, 'only one Checkout Session created');
    assert.equal(auths().length, 1, 'only one attempt recorded');
    // The customer can continue with that one session.
    holdFirstCreateForConcurrency = false;
    const again = await startCheckout();
    assert.equal(again.status, 200);
    assert.equal(again.body.url, sessions[0].url);
  });

  test('a second, different attempt while one is open is refused by the one-active-attempt rule', async () => {
    await readyBooking('silver');
    await startCheckout(); // pending attempt, cs_1 open
    // HubSpot re-prices Silver while that checkout is still open: a different request.
    assert.equal((await sync({ silverToRa: '60.00' })).status, 200);
    const r = await startCheckout();
    assert.equal(r.status, 409);
    assert.match(r.body.error, /already in progress/);
    assert.equal(sessions.length, 2, 'Stripe created one...');
    assert.equal(sessions[1].status, 'expired', '...which was expired immediately, never left payable');
    assert.equal(auths().filter((x) => x.status === 'pending').length, 1);
  });

  test('fresh booking link with unchanged pricing after expiry: new session returning to the new link', async () => {
    await readyBooking('gold');
    await startCheckout();
    await authorize('cs_1', 'pi_1');
    await stripeEndsHold('pi_1', 'expired');
    const freshToken = generateBookingToken(REF, 14 * DAY + 3600);
    assert.notEqual(freshToken, token);
    const r = await post('/book/api/create-checkout-session-by-token', { token: freshToken });
    assert.equal(r.status, 200);
    assert.equal(sessions.length, 2);
    assert.ok(sessions[1].params.success_url.includes(encodeURIComponent(freshToken)));
    assert.equal(sessions[1].params.line_items[0].price_data.unit_amount, 185000, 'unchanged price');
  });

  test('fresh booking link while the same attempt is still open: refused cleanly, nothing new created', async () => {
    await readyBooking('gold');
    const first = await startCheckout();
    assert.equal(first.status, 200);
    const freshToken = generateBookingToken(REF, 14 * DAY + 3600);
    const r = await post('/book/api/create-checkout-session-by-token', { token: freshToken });
    assert.equal(r.status, 409, 'previously a 500');
    assert.match(r.body.error, /already in progress/);
    assert.equal(sessions.length, 1);
    assert.deepEqual(auths().map((x) => x.status), ['pending'], 'open attempt untouched');
  });

  test('Silver renewal with changed pricing: change must be accepted, then a new session for the new amount', async () => {
    await readyBooking('silver');
    await startCheckout();
    await authorize('cs_1', 'pi_1');
    await stripeEndsHold('pi_1', 'expired');
    assert.equal((await sync({ silverToRa: '60.00', silverTotal: '524.08' })).status, 200);

    const unaccepted = await startCheckout();
    assert.equal(unaccepted.status, 409);
    assert.equal(unaccepted.body.amountChanged, true);
    assert.equal(sessions.length, 1, 'no session before the customer sees the new amount');

    const accepted = await startCheckout({ acceptedAmountCents: 6000 });
    assert.equal(accepted.status, 200);
    assert.equal(sessions[1].params.line_items[0].price_data.unit_amount, 6000);
    assert.equal(created().at(-1)[1], `checkout_${REF}_silver_6000_after_${rowFor('pi_1').id}`);
    await authorize('cs_2', 'pi_2');
    assert.equal(rowFor('pi_2').status, 'authorized', 'webhook accepts the new Silver amount');
  });

  test('Gold renewal keeps the accepted price even after HubSpot re-prices', async () => {
    await readyBooking('gold');
    await startCheckout();
    await authorize('cs_1', 'pi_1');
    await stripeEndsHold('pi_1', 'expired');
    assert.equal((await sync({ gold: '1950' })).status, 200);
    const r = await startCheckout();
    assert.equal(r.status, 200);
    assert.equal(sessions[1].params.line_items[0].price_data.unit_amount, 185000, 'accepted Gold amount');
    await authorize('cs_2', 'pi_2');
    assert.equal(rowFor('pi_2').status, 'authorized');
    assert.equal(rowFor('pi_2').amount_cents, 185000);
  });

  test('a captured payment blocks any new checkout', async () => {
    await readyBooking('gold');
    db.payment_authorizations.push({ id: nextId++, reference_id: REF, package: 'gold', amount_cents: 185000, status: 'captured', stripe_checkout_session_id: 'cs_old', authorized_at: new Date().toISOString() });
    const r = await startCheckout();
    assert.equal(r.status, 409);
    assert.match(r.body.error, /already been authorized/);
    assert.equal(created().length, 0, 'Stripe never called');
  });

  test('an active (authorized) hold blocks a second checkout', async () => {
    await readyBooking('gold');
    await startCheckout();
    await authorize('cs_1', 'pi_1');
    booking().status = 'ready_for_payment'; // even if details were somehow unlocked
    const r = await startCheckout();
    assert.equal(r.status, 409);
    assert.equal(created().length, 1);
  });

  test('a canceled booking blocks a new checkout, even after its hold expired', async () => {
    await readyBooking('gold');
    await startCheckout();
    await authorize('cs_1', 'pi_1');
    await stripeEndsHold('pi_1', 'expired');
    db.booking_cancellations.push({ reference_id: REF, cancellation_status: 'completed' });
    const r = await startCheckout();
    assert.equal(r.status, 409);
    assert.match(r.body.error, /has been canceled/);
    assert.equal(created().length, 1, 'no new session');
  });

  test('Phase 1 capture_before still recorded for a renewal; the earlier deadline is untouched', async () => {
    await readyBooking('gold');
    await startCheckout();
    const d1 = nowS() + 7 * DAY;
    await authorize('cs_1', 'pi_1', d1);
    await stripeEndsHold('pi_1', 'expired');
    await startCheckout();
    const d2 = nowS() + 6 * DAY;
    await authorize('cs_2', 'pi_2', d2);
    assert.equal(rowFor('pi_1').capture_before, new Date(d1 * 1000).toISOString());
    assert.equal(rowFor('pi_2').capture_before, new Date(d2 * 1000).toISOString());
    assert.ok(rowFor('pi_2').expires_at_estimate, 'existing estimate still written');
  });
});

// ---------- declined payment attempts (realistic Stripe transitions) ----------
// Stripe (API 2022-08-01 and later): a Checkout Session in payment mode has no PaymentIntent until
// the customer submits payment, so checkout records the row with stripe_payment_intent_id = null.
// A declined attempt returns the PaymentIntent to requires_payment_method "so that the payment can
// be retried" and the session stays open; a successful attempt leaves the PaymentIntent in
// requires_capture (manual capture) and the session complete. Only an expired session is final
// ("No further processing will occur").
const DECLINE = { code: 'card_declined', decline_code: 'generic_decline', message: 'Your card was declined.', payment_method: { id: 'pm_x', card: { brand: 'visa', last4: '0002', fingerprint: 'fp_PRIVATE' } } };
const sessionById = (id) => sessions.find((s) => s.id === id);
function piFor(sessionId) {
  const s = sessionById(sessionId);
  if (!s.payment_intent) {
    s.payment_intent = `pi_${sessionId}`;
    pis.set(s.payment_intent, { id: s.payment_intent, status: 'requires_payment_method', amount: s.params.line_items[0].price_data.unit_amount, metadata: { reference_id: REF }, latest_charge: null, last_payment_error: null });
  }
  return pis.get(s.payment_intent);
}
/** The customer submits a card in the open session and it is declined. */
async function customerDeclined(sessionId) {
  const s = sessionById(sessionId);
  assert.equal(s.status, 'open', 'a payment can only be attempted in an open session');
  const pi = piFor(sessionId);
  pi.status = 'requires_payment_method';
  pi.last_payment_error = structuredClone(DECLINE);
  const snapshot = { ...pi, last_payment_error: structuredClone(DECLINE) };
  assert.equal((await webhook('payment_intent.payment_failed', snapshot)).status, 200);
  return snapshot;
}
/** The customer retries in the same session and the authorization succeeds. */
async function customerSucceeds(sessionId, captureBefore = nowS() + 7 * DAY) {
  const s = sessionById(sessionId);
  assert.equal(s.status, 'open');
  const pi = piFor(sessionId);
  charges.set(`ch_${pi.id}`, cardCharge(`ch_${pi.id}`, captureBefore));
  pi.status = 'requires_capture'; pi.latest_charge = `ch_${pi.id}`; pi.last_payment_error = null;
  s.status = 'complete';
  assert.equal((await webhook('checkout.session.completed', { id: s.id, client_reference_id: REF, payment_intent: pi.id, metadata: { reference_id: REF } })).status, 200);
  return pi;
}
/** Stripe expires the session (24 hours by default, or on an expire call). */
async function sessionExpires(sessionId) {
  const s = sessionById(sessionId);
  s.status = 'expired';
  assert.equal((await webhook('checkout.session.expired', { id: s.id, client_reference_id: REF })).status, 200);
}
const payableSessions = () => sessions.filter((s) => s.status === 'open');
/** Every hold Stripe has (requires_capture) must be tracked by an authorized row for it. */
function assertNoUntrackedHolds() {
  for (const pi of pis.values()) {
    if (pi.status !== 'requires_capture') continue;
    const row = rowFor(pi.id);
    assert.ok(row && ['authorized', 'capturing', 'captured'].includes(row.status), `hold ${pi.id} is tracked (row ${row?.status ?? 'missing'})`);
  }
}
function assertAtMostOnePayableSession() { assert.ok(payableSessions().length <= 1, `payable sessions: ${payableSessions().map((s) => s.id)}`); }

describe('Phase 2B: declined payment attempts', () => {
  const logged = [];
  const originalConsole = {};
  beforeEach(() => {
    logged.length = 0;
    for (const k of ['log', 'warn', 'error']) { originalConsole[k] = console[k]; console[k] = (...a) => { logged.push([k, a.map(String).join(' ')]); }; }
  });
  const restoreConsole = () => { for (const k of Object.keys(originalConsole)) console[k] = originalConsole[k]; };
  const errors = () => logged.filter(([k]) => k === 'error').map(([, m]) => m);

  test('decline, then success in the same Checkout Session: recorded, capture_before kept, one session', async () => {
    try {
      await readyBooking('gold');
      await startCheckout();
      await customerDeclined('cs_1');
      const row = auths()[0];
      assert.equal(row.status, 'pending', 'the open session is still tracked');
      assertAtMostOnePayableSession();

      const deadline = nowS() + 6 * DAY;
      await customerSucceeds('cs_1', deadline);
      assert.equal(row.status, 'authorized');
      assert.equal(row.stripe_payment_intent_id, 'pi_cs_1');
      assert.equal(row.status_reason, null, 'decline note cleared on success');
      assert.equal(row.capture_before, new Date(deadline * 1000).toISOString(), 'Phase 1 deadline recorded');
      assert.equal(booking().status, 'payment_authorized');
      assert.deepEqual(cardHoldWrites(), [[REF, 'Authorized']]);
      assert.equal(sessions.length, 1);
      assertNoUntrackedHolds();
      assert.deepEqual(errors(), [], 'no error logged for an ordinary decline');
      assert.ok(logged.every(([, m]) => !m.includes('0002') && !m.includes('fp_PRIVATE')), 'no card data logged');
    } finally { restoreConsole(); }
  });

  test('several declines, then success: recorded once', async () => {
    try {
      await readyBooking('silver');
      await startCheckout();
      for (let i = 0; i < 3; i++) await customerDeclined('cs_1');
      assert.equal(auths()[0].status, 'pending');
      await customerSucceeds('cs_1');
      assert.equal(auths()[0].status, 'authorized');
      assert.equal(auths()[0].amount_cents, 5181);
      assert.equal(auths().length, 1);
      assertNoUntrackedHolds();
    } finally { restoreConsole(); }
  });

  test('the defect path: row already knows the PaymentIntent when the decline arrives -> stays pending, retry recorded', async () => {
    // Older Stripe API versions created the PaymentIntent with the session; the row then had its
    // id at decline time and the previous handler marked it 'failed' while the session stayed
    // payable, so the successful retry below went unrecorded.
    try {
      await readyBooking('gold');
      await startCheckout();
      piFor('cs_1');
      auths()[0].stripe_payment_intent_id = 'pi_cs_1';
      await customerDeclined('cs_1');
      assert.equal(auths()[0].status, 'pending', 'previously "failed"');
      assert.equal(auths()[0].status_reason, 'Your card was declined.', "Stripe's customer-facing message noted");
      const again = await startCheckout();
      assert.equal(again.status, 200);
      assert.equal(again.body.url, sessions[0].url, 'reopening returns the same, still-payable session');
      assert.equal(sessions.length, 1, 'previously a second payable session was created');
      await customerSucceeds('cs_1');
      assert.equal(auths()[0].status, 'authorized', 'previously an untracked hold');
      assertNoUntrackedHolds();
    } finally { restoreConsole(); }
  });

  test('decline, then reopening checkout from the booking page: same session, no second payable one', async () => {
    try {
      await readyBooking('gold');
      const first = await startCheckout();
      await customerDeclined('cs_1');
      const again = await startCheckout();
      assert.equal(again.status, 200);
      assert.equal(again.body.url, first.body.url);
      assert.equal(sessions.length, 1);
      assertAtMostOnePayableSession();
      await customerSucceeds('cs_1');
      assert.equal(auths()[0].status, 'authorized');
      assertNoUntrackedHolds();
    } finally { restoreConsole(); }
  });

  test('decline, then a new booking link: no replacement session while the first is payable', async () => {
    try {
      await readyBooking('gold');
      await startCheckout();
      await customerDeclined('cs_1');
      const fresh = await post('/book/api/create-checkout-session-by-token', { token: generateBookingToken(REF, 14 * DAY + 3600) });
      assert.equal(fresh.status, 409);
      assert.match(fresh.body.error, /already in progress/);
      assert.equal(sessions.length, 1);
      assertAtMostOnePayableSession();
      await customerSucceeds('cs_1'); // the customer finishes in the original session
      assert.equal(auths()[0].status, 'authorized');
      assertNoUntrackedHolds();
    } finally { restoreConsole(); }
  });

  test('decline, then the session genuinely expires: attempt ends; a new checkout then works', async () => {
    try {
      await readyBooking('gold');
      await startCheckout();
      await customerDeclined('cs_1');
      await sessionExpires('cs_1');
      assert.equal(auths()[0].status, 'failed');
      assert.equal(payableSessions().length, 0);
      const r = await startCheckout();
      assert.equal(r.status, 200);
      assert.equal(sessions.length, 2);
      assert.equal(created().at(-1)[1], `checkout_${REF}_gold_185000_after_${auths()[0].id}`);
      assertAtMostOnePayableSession();
      assert.equal(cardHoldWrites().length, 0, 'no hold ever existed, so no "Not Authorized" write');
    } finally { restoreConsole(); }
  });

  test('expiry and a canceled PaymentIntent, in either order, both end the attempt as failed', async () => {
    try {
      for (const order of [['expired', 'canceled'], ['canceled', 'expired']]) {
        for (const t of Object.keys(db)) db[t].length = 0;
        sessions.length = 0; idempotency.clear(); pis.clear(); hubspot.length = 0;
        db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_synced_at: null, pricing_status: null });
        await readyBooking('gold');
        await startCheckout();
        const pi = piFor('cs_1');
        auths()[0].stripe_payment_intent_id = pi.id;
        await customerDeclined('cs_1');
        for (const step of order) {
          if (step === 'expired') await sessionExpires('cs_1');
          else { pi.status = 'canceled'; pi.cancellation_reason = 'abandoned'; assert.equal((await webhook('payment_intent.canceled', { ...pi })).status, 200); }
        }
        assert.equal(auths()[0].status, 'failed', order.join(' then '));
        assert.equal(cardHoldWrites().length, 0);
      }
    } finally { restoreConsole(); }
  });

  test('success followed by a delayed payment-failure event: the authorization is never regressed', async () => {
    try {
      await readyBooking('gold');
      await startCheckout();
      const failure = await customerDeclined('cs_1');
      await customerSucceeds('cs_1');
      const before = structuredClone(auths()[0]);
      const writes = hubspot.length;
      assert.equal((await webhook('payment_intent.payment_failed', failure)).status, 200); // late redelivery
      assert.deepEqual(auths()[0], before, 'still authorized, unchanged');
      assert.equal(booking().status, 'payment_authorized');
      assert.equal(hubspot.length, writes);
      // Also after capture.
      auths()[0].status = 'captured';
      assert.equal((await webhook('payment_intent.payment_failed', failure)).status, 200);
      assert.equal(auths()[0].status, 'captured');
    } finally { restoreConsole(); }
  });

  test('duplicate payment-failure events change nothing beyond the note', async () => {
    try {
      await readyBooking('gold');
      await startCheckout();
      piFor('cs_1');
      auths()[0].stripe_payment_intent_id = 'pi_cs_1';
      const failure = await customerDeclined('cs_1');
      const once = structuredClone(auths()[0]);
      for (let i = 0; i < 3; i++) assert.equal((await webhook('payment_intent.payment_failed', failure)).status, 200);
      assert.equal(auths()[0].status, 'pending');
      assert.equal(auths()[0].status_reason, once.status_reason);
      assert.equal(auths().length, 1);
      assert.equal(sessions.length, 1);
    } finally { restoreConsole(); }
  });

  test('concurrent retries after a decline: one session only', async () => {
    try {
      await readyBooking('gold');
      await startCheckout();
      await customerDeclined('cs_1');
      const results = await Promise.all([startCheckout(), startCheckout(), startCheckout()]);
      assert.ok(results.every((r) => r.status === 200 && r.body.url === sessions[0].url), 'all get the same session');
      assert.equal(sessions.length, 1);
      assert.equal(auths().length, 1);
      assertAtMostOnePayableSession();
    } finally { restoreConsole(); }
  });

  test('the earlier session completes while a replacement is requested (before and after its webhook)', async () => {
    try {
      // (a) Stripe has completed the session but its webhook has not arrived yet.
      await readyBooking('gold');
      await startCheckout();
      await customerDeclined('cs_1');
      const pi = piFor('cs_1');
      sessionById('cs_1').status = 'complete'; pi.status = 'requires_capture';
      charges.set(`ch_${pi.id}`, cardCharge(`ch_${pi.id}`, nowS() + 7 * DAY)); pi.latest_charge = `ch_${pi.id}`;
      const during = await startCheckout();
      assert.equal(during.status, 200);
      assert.equal(during.body.url, sessions[0].url, 'the same (now complete) session; no replacement created');
      assert.equal(sessions.length, 1);
      // (b) The webhook arrives; the hold is recorded; a later request is refused.
      assert.equal((await webhook('checkout.session.completed', { id: 'cs_1', client_reference_id: REF, payment_intent: pi.id, metadata: { reference_id: REF } })).status, 200);
      assert.equal(auths()[0].status, 'authorized');
      const after = await startCheckout();
      assert.equal(after.status, 409, 'refused: the booking is now locked as authorized');
      assert.equal(booking().status, 'payment_authorized');
      assert.equal(sessions.length, 1, 'no replacement session');
      assertNoUntrackedHolds();
    } finally { restoreConsole(); }
  });

  test('booking canceled while the declined checkout is open: a later success is released, not left untracked', async () => {
    try {
      await readyBooking('gold');
      await startCheckout();
      await customerDeclined('cs_1');
      db.booking_cancellations.push({ reference_id: REF, cancellation_status: 'in_progress' });
      const blocked = await startCheckout();
      assert.equal(blocked.status, 409, 'no new checkout for a canceled booking');
      const pi = await customerSucceeds('cs_1');
      assert.equal(pis.get(pi.id).status, 'canceled', 'the hold placed after cancellation is released');
      assert.equal(auths()[0].status, 'canceled');
      assert.equal(booking().status, 'ready_for_payment', 'never locked as a confirmed booking');
    } finally { restoreConsole(); }
  });

  test('a hold Stripe reports for a row that is not tracking it is reported, not silently ignored', async () => {
    try {
      await readyBooking('gold');
      await startCheckout();
      auths()[0].status = 'failed'; // e.g. written by the previous decline handling
      await customerSucceeds('cs_1');
      assert.equal(auths()[0].status, 'failed', 'not altered automatically');
      const e = errors().filter((m) => m.startsWith('Untracked Stripe hold'));
      assert.equal(e.length, 1);
      assert.match(e[0], /session cs_1 for RA-900317 .* payment record is "failed"/);
      // A duplicate delivery of a recorded authorization is not reported.
      for (const t of Object.keys(db)) db[t].length = 0;
      sessions.length = 0; idempotency.clear(); pis.clear(); logged.length = 0;
      db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_synced_at: null, pricing_status: null });
      await readyBooking('gold');
      await startCheckout();
      await customerSucceeds('cs_1');
      assert.equal((await webhook('checkout.session.completed', { id: 'cs_1', client_reference_id: REF, payment_intent: 'pi_cs_1', metadata: { reference_id: REF } })).status, 200);
      assert.deepEqual(errors(), []);
    } finally { restoreConsole(); }
  });
});

// ---------- amount mismatch (a live hold the booking does not accept) ----------
const MISMATCH_MESSAGE = 'Your payment authorization requires review. Please do not submit another payment. Contact Road America for assistance.';
const REPRICE = { silver: { silverToRa: '60.00', silverTotal: '524.08' }, gold: { gold: '1950' } };
/** HubSpot re-prices while checkout is open; the customer then pays the old amount. */
async function mismatchedBooking(pkg, deadline = nowS() + 7 * DAY) {
  await readyBooking(pkg);
  assert.equal((await startCheckout()).status, 200);
  assert.equal((await sync(REPRICE[pkg])).status, 200);
  await customerSucceeds('cs_1', deadline);
  const row = auths()[0];
  assert.equal(row.status, 'amount_mismatch');
  return row;
}
const capture = () => post('/api/integrations/hubspot-capture-request', { quote_number: REF, ticket_id: 'T-1' }, { 'X-Webhook-Secret': process.env.HUBSPOT_CAPTURE_WEBHOOK_SECRET });
const retrievesOf = (id) => stripeCalls.filter((c) => c[0] === 'retrieve' && c[1] === id).length;

describe('Phase 2B: amount mismatch', () => {
  const logged = [];
  const originalConsole = {};
  beforeEach(() => {
    logged.length = 0;
    for (const k of ['log', 'warn', 'error']) { originalConsole[k] = console[k]; console[k] = (...a) => { logged.push([k, a.map(String).join(' ')]); }; }
  });
  const restoreConsole = () => { for (const k of Object.keys(originalConsole)) console[k] = originalConsole[k]; };
  const errors = () => logged.filter(([k]) => k === 'error').map(([, m]) => m);

  for (const [pkg, held, now] of [['silver', 5181, 6000], ['gold', 185000, 195000]]) {
    test(`${pkg}: mismatch keeps the PaymentIntent id and Stripe deadline, never authorizes, never touches HubSpot`, async () => {
      try {
        const deadline = nowS() + 6 * DAY + 3600;
        const row = await mismatchedBooking(pkg, deadline);
        assert.equal(row.stripe_payment_intent_id, 'pi_cs_1', 'verified PaymentIntent recorded');
        assert.equal(row.capture_before, new Date(deadline * 1000).toISOString(), 'Phase 1 deadline recorded');
        assert.equal(row.status_reason, `PaymentIntent amount ${held} does not match currently expected ${now}`);
        assert.ok(!row.authorized_at, 'a mismatched amount is never accepted terms');
        assert.equal(pis.get('pi_cs_1').status, 'requires_capture', 'hold left in place: no automatic release');
        assert.ok(!stripeCalls.some((c) => c[0] === 'cancel' || c[0] === 'capture'));
        assert.equal(booking().status, 'ready_for_payment', 'booking not locked as authorized');
        assert.deepEqual(cardHoldWrites(), [], 'HubSpot never shown "Authorized" for it');
      } finally { restoreConsole(); }
    });

    test(`${pkg}: another checkout is blocked with the review message while the hold is live`, async () => {
      try {
        await mismatchedBooking(pkg);
        for (let i = 0; i < 2; i++) {
          const r = await startCheckout({ acceptedAmountCents: now });
          assert.equal(r.status, 409);
          assert.deepEqual(r.body, { error: MISMATCH_MESSAGE }, 'no prices or technical details');
        }
        assert.equal(created().length, 1, 'no second Checkout Session');
        assert.equal(retrievesOf('pi_cs_1'), 1 + 2, 'webhook retrieve + one verification per blocked attempt');
        assert.equal(auths().length, 1);
      } finally { restoreConsole(); }
    });

    test(`${pkg}: confirmed expiry resolves the row, keeps the mismatch detail, and restores renewal at current pricing`, async () => {
      try {
        const row = await mismatchedBooking(pkg);
        const pi = pis.get('pi_cs_1'); pi.status = 'canceled'; pi.cancellation_reason = 'expired';
        assert.equal((await webhook('payment_intent.canceled', { ...pi })).status, 200);
        assert.equal(row.status, 'expired');
        assert.equal(row.status_reason, `PaymentIntent amount ${held} does not match currently expected ${now} | Hold ended in Stripe (expired; payment_intent.canceled).`);
        assert.ok(row.canceled_at);
        assert.deepEqual(cardHoldWrites(), [], 'no HubSpot change needed');
        const r = await startCheckout({ acceptedAmountCents: now });
        assert.equal(r.status, 200, 'booking can be authorized again');
        assert.equal(sessions.at(-1).params.line_items[0].price_data.unit_amount, now, 'current pricing (the mismatch was never accepted)');
        await customerSucceeds('cs_2');
        assert.equal(rowFor('pi_cs_2').status, 'authorized');
        assertNoUntrackedHolds();
      } finally { restoreConsole(); }
    });
  }

  test('capture is refused while only the mismatched hold exists', async () => {
    try {
      await mismatchedBooking('gold');
      db.quotes[0].website_tracking_status = 'Carrier Assigned';
      const r = await capture();
      assert.equal(r.status, 409);
      assert.equal(r.body.result, 'no_active_authorization');
      assert.ok(!stripeCalls.some((c) => c[0] === 'capture'));
      assert.equal(auths()[0].status, 'amount_mismatch');
    } finally { restoreConsole(); }
  });

  test('concurrent checkout attempts during a mismatch: all blocked, nothing created', async () => {
    try {
      await mismatchedBooking('silver');
      const results = await Promise.all([1, 2, 3].map(() => startCheckout({ acceptedAmountCents: 6000 })));
      assert.ok(results.every((r) => r.status === 409 && r.body.error === MISMATCH_MESSAGE));
      assert.equal(created().length, 1);
    } finally { restoreConsole(); }
  });

  test('race: the mismatch is recorded between the checkout guard and the insert -> the index refuses the second attempt', async () => {
    try {
      await readyBooking('silver');
      await startCheckout(); // cs_1 pending
      await sync(REPRICE.silver);
      beforeCreate = () => customerSucceeds('cs_1'); // webhook lands after the guard, before the insert
      const r = await startCheckout();
      assert.equal(r.status, 409);
      assert.equal(auths().filter((x) => x.status !== 'failed').map((x) => x.status).join(), 'amount_mismatch', 'one active attempt only');
      assert.equal(sessions[1].status, 'expired', 'the extra session was closed immediately');
      assertAtMostOnePayableSession();
    } finally { restoreConsole(); }
  });

  test('same race WITHOUT the widened index: a second attempt is recorded (why the migration is required)', async () => {
    try {
      withoutMismatchIndex = true;
      await readyBooking('silver');
      await startCheckout();
      await sync(REPRICE.silver);
      beforeCreate = () => customerSucceeds('cs_1');
      const r = await startCheckout();
      assert.equal(r.status, 200, 'the application check alone cannot stop it');
      assert.deepEqual(auths().map((x) => x.status), ['amount_mismatch', 'pending']);
    } finally { restoreConsole(); }
  });

  test('missed expiry webhook: checkout verifies the hold in Stripe, resolves it, then proceeds', async () => {
    try {
      const row = await mismatchedBooking('silver');
      const pi = pis.get('pi_cs_1'); pi.status = 'canceled'; pi.cancellation_reason = 'expired'; // no webhook
      const r = await startCheckout({ acceptedAmountCents: 6000 });
      assert.equal(r.status, 200);
      assert.equal(row.status, 'expired');
      assert.match(row.status_reason, /\| Hold ended in Stripe \(expired; verified at checkout\)\.$/);
      assert.equal(created().length, 2);
    } finally { restoreConsole(); }
  });

  test('hold released outside the flow (reason requested_by_customer), webhook missed: resolved as canceled', async () => {
    try {
      const row = await mismatchedBooking('gold');
      const pi = pis.get('pi_cs_1'); pi.status = 'canceled'; pi.cancellation_reason = 'requested_by_customer';
      const r = await startCheckout();
      assert.equal(r.status, 200);
      assert.equal(row.status, 'canceled');
    } finally { restoreConsole(); }
  });

  test('Stripe unavailable during verification: blocked and logged, row unchanged', async () => {
    try {
      const row = await mismatchedBooking('silver');
      const before = structuredClone(row);
      retrieveFails = true;
      const r = await startCheckout({ acceptedAmountCents: 6000 });
      assert.equal(r.status, 409);
      assert.equal(r.body.error, MISMATCH_MESSAGE);
      assert.deepEqual(row, before);
      assert.ok(errors().some((m) => m.startsWith('Could not verify the mismatched hold for RA-900317')));
    } finally { restoreConsole(); }
  });

  for (const [status, logsError] of [['requires_capture', false], ['processing', false], ['succeeded', true], ['requires_payment_method', true], ['requires_action', true]]) {
    test(`PaymentIntent "${status}": checkout stays blocked${logsError ? ' and the exception is logged' : ''}`, async () => {
      try {
        const row = await mismatchedBooking('silver');
        pis.get('pi_cs_1').status = status;
        const r = await startCheckout({ acceptedAmountCents: 6000 });
        assert.equal(r.status, 409);
        assert.equal(r.body.error, MISMATCH_MESSAGE);
        assert.equal(row.status, 'amount_mismatch', 'never replaced while not confirmed canceled');
        assert.equal(created().length, 1);
        assert.equal(errors().some((m) => m.includes('row ') && m.includes('checkout blocked')), logsError);
      } finally { restoreConsole(); }
    });
  }

  test('mismatch row without a PaymentIntent id (pre-Phase-2B shape): verified via its Checkout Session', async () => {
    try {
      const row = await mismatchedBooking('gold');
      row.stripe_payment_intent_id = null;
      const pi = pis.get('pi_cs_1'); pi.status = 'canceled'; pi.cancellation_reason = 'automatic';
      const r = await startCheckout();
      assert.equal(r.status, 200);
      assert.equal(row.status, 'expired');
      assert.ok(stripeCalls.some((c) => c[0] === 'sessions.retrieve' && c[1] === 'cs_1'));
      // And with no PaymentIntent anywhere: blocked and logged.
      for (const t of Object.keys(db)) db[t].length = 0;
      sessions.length = 0; idempotency.clear(); pis.clear(); logged.length = 0;
      db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_synced_at: null, pricing_status: null });
      const row2 = await mismatchedBooking('gold');
      row2.stripe_payment_intent_id = null; sessions[0].payment_intent = null;
      const blocked = await startCheckout();
      assert.equal(blocked.status, 409);
      assert.ok(errors().some((m) => m.includes('has no PaymentIntent to verify')));
    } finally { restoreConsole(); }
  });

  test('duplicate and out-of-order events never overwrite the financial state', async () => {
    try {
      const row = await mismatchedBooking('silver');
      const completedEvent = { id: 'cs_1', client_reference_id: REF, payment_intent: 'pi_cs_1', metadata: { reference_id: REF } };
      // Duplicate completion while mismatched (still mismatched, or the price changed back).
      assert.equal((await webhook('checkout.session.completed', completedEvent)).status, 200);
      assert.equal(row.status, 'amount_mismatch');
      await sync({ silverToRa: '51.81', silverTotal: '515.89' });
      assert.equal((await webhook('checkout.session.completed', completedEvent)).status, 200);
      assert.equal(row.status, 'amount_mismatch', 'a matching amount later never turns it into an authorization');
      assert.ok(!errors().some((m) => m.startsWith('Untracked Stripe hold')), 'tracked, so not reported as untracked');
      // A late failure event.
      assert.equal((await webhook('payment_intent.payment_failed', { ...pis.get('pi_cs_1'), last_payment_error: DECLINE })).status, 200);
      assert.equal(row.status, 'amount_mismatch');
      // Expiry, then duplicates of it and a late completion.
      const pi = pis.get('pi_cs_1'); pi.status = 'canceled'; pi.cancellation_reason = 'expired';
      for (let i = 0; i < 3; i++) assert.equal((await webhook('payment_intent.canceled', { ...pi })).status, 200);
      const resolved = structuredClone(row);
      assert.equal(row.status, 'expired');
      assert.equal(row.status_reason.split('| Hold ended').length, 2, 'resolution recorded once');
      assert.equal((await webhook('checkout.session.completed', completedEvent)).status, 200);
      assert.deepEqual(row, resolved);
      // A cancellation that has claimed a mismatched row is not overridden by an expiry event.
      for (const t of Object.keys(db)) db[t].length = 0;
      sessions.length = 0; idempotency.clear(); pis.clear();
      db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_synced_at: null, pricing_status: null });
      const row2 = await mismatchedBooking('silver');
      row2.status = 'canceling';
      const pi2 = pis.get('pi_cs_1'); pi2.status = 'canceled'; pi2.cancellation_reason = 'requested_by_customer';
      assert.equal((await webhook('payment_intent.canceled', { ...pi2 })).status, 200);
      assert.equal(row2.status, 'canceling', 'left to the cancellation flow');
    } finally { restoreConsole(); }
  });
});
