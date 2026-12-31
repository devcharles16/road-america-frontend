// Representative PRODUCTION callers run through the REAL restricted Stripe facade (RA-01 Phase 2E,
// E1). Unlike the other suites, utils/stripeClient.js is NOT mocked: getStripeClient() builds the
// real facade, and only the `stripe` package beneath it is replaced by an offline fake SDK. So every
// argument the real routes pass must get through the facade's allowlist unchanged, and every SDK
// result and error must come back unchanged. Webhook signatures are verified by the real stripe-node
// code (local HMAC only). In-memory database; HubSpot calls recorded; nothing external contacted.
import { test, describe, mock, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createRequire } from 'node:module';
import { makeRpc, cancellationHubspotStubs } from './helpers/cancellationFakes.js';

// The real stripe-node (CommonJS entry, loaded before the ESM `stripe` specifier is mocked) is used
// only for local webhook signature generation and verification.
const RealStripe = createRequire(import.meta.url)('stripe');
const realWebhooks = new RealStripe('sk_test_placeholderForOfflineTests').webhooks;

process.env.STRIPE_SECRET_KEY = 'sk_test_placeholderForOfflineTests';
process.env.STRIPE_ENVIRONMENT = 'sandbox';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_offline_caller_tests';
process.env.HUBSPOT_SYNC_WEBHOOK_SECRET = 'sync-secret-test-only';
process.env.HUBSPOT_CAPTURE_WEBHOOK_SECRET = 'capture-secret-test-only';
process.env.BOOKING_LINK_SECRET = 'booking-link-secret-test-only';

// ---------- in-memory database ----------
const db = { quotes: [], booking_selections: [], booking_details: [], payment_authorizations: [], shipments: [], booking_cancellations: [] };
let nextId = 1;
let failNextAuthorizationInsert = null;
function from(table) {
  const st = { op: null, filters: [], order: null, limit: null, payload: null, returning: false, single: false };
  const exec = () => {
    const rows = db[table];
    let matched = rows.filter((r) => st.filters.every((f) => f(r)));
    if (st.op === 'insert') {
      if (table === 'payment_authorizations' && failNextAuthorizationInsert) {
        const error = failNextAuthorizationInsert; failNextAuthorizationInsert = null;
        return { data: null, error };
      }
      const row = { id: nextId++, created_at: new Date(Date.now() + nextId).toISOString(), ...st.payload };
      rows.push(row);
      return { data: st.returning ? row : null, error: null };
    }
    if (st.op === 'update') {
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

// ---------- offline fake Stripe SDK (replaces the `stripe` package only) ----------
const sdkCalls = []; // { op, argc, args }
const sessions = new Map();
const pis = new Map();
const constructed = [];
let nextCaptureError = null; // { error, applied }
let seq = 0;
const futureSeconds = () => Math.floor(Date.now() / 1000) + 6 * 24 * 3600;
const clone = (v) => JSON.parse(JSON.stringify(v));

class FakeStripeSDK {
  constructor(key, ...rest) {
    constructed.push({ keyIsPlaceholder: key === process.env.STRIPE_SECRET_KEY, extraArgs: rest.length });
    const self = this;
    const record = (owner, op, args) => {
      if (owner !== op.split('.').slice(0, -1).reduce((o, k) => o[k], self)) throw new Error(`binding lost: ${op}`);
      sdkCalls.push({ op, argc: args.length, args: clone(args) });
    };
    this.webhooks = realWebhooks; // real local signature verification (needs its own binding)
    this.checkout = {
      sessions: {
        async create(...args) {
          record(this, 'checkout.sessions.create', args);
          const s = { id: `cs_test_e1${++seq}`, object: 'checkout.session', url: `https://checkout.invalid/e1${seq}`, status: 'open', payment_intent: null, livemode: false, client_reference_id: args[0].client_reference_id, metadata: args[0].metadata, amount: args[0].line_items[0].price_data.unit_amount };
          sessions.set(s.id, s);
          return clone(s);
        },
        async retrieve(...args) { record(this, 'checkout.sessions.retrieve', args); return clone(sessions.get(args[0])); },
        async expire(...args) {
          record(this, 'checkout.sessions.expire', args);
          const s = sessions.get(args[0]); s.status = 'expired';
          return clone(s);
        },
      },
    };
    this.paymentIntents = {
      async retrieve(...args) {
        record(this, 'paymentIntents.retrieve', args);
        const pi = clone(pis.get(args[0]));
        if (args[1]?.expand?.includes('latest_charge')) pi.latest_charge = { id: 'ch_test_1', payment_method_details: { card: { capture_before: futureSeconds() } } };
        return pi;
      },
      async capture(...args) {
        record(this, 'paymentIntents.capture', args);
        const pi = pis.get(args[0]);
        if (nextCaptureError) {
          const { error, applied } = nextCaptureError; nextCaptureError = null;
          if (applied) { pi.status = 'succeeded'; pi.amount_received = args[1].amount_to_capture; }
          throw error;
        }
        pi.status = 'succeeded'; pi.amount_received = args[1].amount_to_capture;
        return clone(pi);
      },
      async cancel(...args) {
        record(this, 'paymentIntents.cancel', args);
        const pi = pis.get(args[0]);
        pi.status = 'canceled'; pi.cancellation_reason = args[1]?.cancellation_reason ?? 'requested_by_customer';
        return clone(pi);
      },
    };
  }
}

const hubspot = [];
const hs = (name) => async (...args) => { hubspot.push([name, ...args]); return null; };

mock.module('stripe', { exports: { default: FakeStripeSDK } });
mock.module('../supabaseClient.js', { exports: { default: { from, rpc: makeRpc(db) } } });
mock.module('../utils/hubspotTickets.js', {
  exports: {
    finalizeCaptureOutcome: hs('finalizeCaptureOutcome'), syncCardHoldStatusToHubspot: hs('syncCardHoldStatusToHubspot'),
    resolveTicketId: hs('resolveTicketId'), getLatestTrackingStatusFromHubspot: hs('getLatestTrackingStatusFromHubspot'),
    syncBookingDetailsToHubspot: hs('syncBookingDetailsToHubspot'), syncSelectedPackageToHubspot: hs('syncSelectedPackageToHubspot'),
    selectLatestPropertyHistoryEntry: () => null, formatPoc: () => '', toHubspotDateMillis: () => null,
    getCardHoldStatusesForQuoteNumbers: async () => new Map(), writeCardHoldStatusToTicket: hs('writeCardHoldStatusToTicket'),
    normalizeQuoteNumberForSearch: (v) => String(v || '').trim().toLowerCase(),
    ...cancellationHubspotStubs(hs('cancellationStub')),
  },
});
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: async () => null } });
mock.module('../notifications/adminAlerts.js', { exports: { sendRouteChangeReviewAlert: async () => null } });
mock.module('../routes/shipmentsRouter.js', { exports: { default: express.Router(), ALLOWED_STATUSES: [] } });

// Real modules from here on; stripeClient.js is the real facade over FakeStripeSDK.
const { getStripeClient } = await import('../utils/stripeClient.js');
const { readOnlyStripe } = await import('../payments/authorizationReconciler.js');
const { releasePaymentForCancellation } = await import('../utils/cancellationPayment.js');
const { default: stripeWebhookRouter } = await import('../routes/stripeWebhookRouter.js');
const { default: hubspotSyncRouter } = await import('../routes/hubspotSyncRouter.js');
const { default: bookingRouter } = await import('../routes/bookingRouter.js');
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
const REF = 'RA-100300';
const token = generateBookingToken(REF);
let syncClock = Date.parse('2026-11-30T10:00:00Z');
const post = async (path, body, headers = {}) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const syncPricing = () => post('/api/integrations/hubspot-pricing', {
  quote_number: REF, hs_lastmodifieddate: new Date((syncClock += 60000)).toISOString(), cd_pricing_status: 'Approved',
  gold_package__total_price: '1850', silver_package__total_price: '1650', silver_package__paid_to_ra: '420', silver_package__paid_to_carrier: '1230',
}, { 'X-Webhook-Secret': process.env.HUBSPOT_SYNC_WEBHOOK_SECRET });
async function readyToPay(pkg = 'gold') {
  await syncPricing();
  db.booking_selections.push({ reference_id: REF, package: pkg });
  db.booking_details.push({ reference_id: REF, status: 'ready_for_payment', pending_customer_confirmation: false });
}
async function signedWebhook(type, object, { secret = process.env.STRIPE_WEBHOOK_SECRET, tamper = false } = {}) {
  const payload = JSON.stringify({ id: `evt_${++seq}`, object: 'event', livemode: false, type, data: { object } });
  const header = realWebhooks.generateTestHeaderString({ payload, secret });
  const r = await fetch(`${base}/api/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: tamper ? payload.replace(type, 'charge.refunded') : payload });
  return { status: r.status, text: await r.text() };
}
async function completeLatestSession(piId) {
  const s = [...sessions.values()].at(-1);
  pis.set(piId, { id: piId, object: 'payment_intent', status: 'requires_capture', amount: s.amount, currency: 'usd', livemode: false, metadata: { reference_id: REF } });
  s.status = 'complete'; s.payment_intent = piId;
  return signedWebhook('checkout.session.completed', { id: s.id, object: 'checkout.session', client_reference_id: REF, payment_intent: piId, metadata: s.metadata, livemode: false, status: 'complete' });
}
const calls = (op) => sdkCalls.filter((c) => c.op === op);
const rowFor = (piId) => db.payment_authorizations.find((r) => r.stripe_payment_intent_id === piId);

beforeEach(() => {
  for (const t of Object.keys(db)) db[t].length = 0;
  sdkCalls.length = 0; sessions.clear(); pis.clear(); hubspot.length = 0;
  failNextAuthorizationInsert = null; nextCaptureError = null;
  db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_synced_at: null, pricing_status: null, website_tracking_status: null });
});

describe('production callers through the real restricted facade', () => {
  test('getStripeClient() is the frozen facade over the SDK built from the configured key', () => {
    const facade = getStripeClient();
    assert.ok(Object.isFrozen(facade) && Object.isFrozen(facade.paymentIntents) && Object.isFrozen(facade.checkout.sessions));
    assert.equal(facade.paymentIntents.confirm, undefined);
    assert.ok(!(facade instanceof FakeStripeSDK));
    assert.deepEqual(constructed, [{ keyIsPlaceholder: true, extraArgs: 0 }], 'SDK constructed once, with the key only (default API version)');
  });

  test('booking checkout: the real route\'s Checkout Session request passes the allowlist unchanged', async () => {
    await readyToPay('gold');
    const r = await post('/book/api/create-checkout-session-by-token', { token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const [c] = calls('checkout.sessions.create');
    assert.equal(c.argc, 2);
    assert.equal(c.args[0].payment_intent_data.capture_method, 'manual');
    assert.equal(c.args[0].line_items[0].price_data.unit_amount, 185000);
    assert.match(c.args[1].idempotencyKey, /^checkout_RA-100300_gold_185000_after_/);
    assert.equal(r.body.url, sessions.get(db.payment_authorizations[0].stripe_checkout_session_id).url);
    assert.equal(db.payment_authorizations[0].status, 'pending');
  });

  test('booking checkout: an orphaned duplicate session is expired through the facade (expire(id) shape)', async () => {
    await readyToPay('gold');
    failNextAuthorizationInsert = { code: '23505', message: 'duplicate key value violates unique constraint "payment_authorizations_active_reference_idx"' };
    const r = await post('/book/api/create-checkout-session-by-token', { token });
    assert.equal(r.status, 409);
    const [e] = calls('checkout.sessions.expire');
    assert.equal(e.argc, 1);
    assert.equal(e.args[0], calls('checkout.sessions.create')[0] && [...sessions.keys()][0]);
  });

  test('webhook: a correctly signed checkout.session.completed is verified by stripe-node and recorded (retrieve with expand)', async () => {
    await readyToPay('gold');
    await post('/book/api/create-checkout-session-by-token', { token });
    const res = await completeLatestSession('pi_test_e1a');
    assert.equal(res.status, 200, res.text);
    const [rt] = calls('paymentIntents.retrieve');
    assert.equal(rt.argc, 2); assert.deepEqual(rt.args[1], { expand: ['latest_charge'] });
    assert.equal(rowFor('pi_test_e1a').status, 'authorized');
    assert.ok(rowFor('pi_test_e1a').capture_before, 'capture deadline recorded from the expanded charge');
  });

  test('webhook: a tampered body, a wrong secret or a missing signature is rejected; nothing is processed', async () => {
    await readyToPay('gold');
    await post('/book/api/create-checkout-session-by-token', { token });
    const before = JSON.stringify(db.payment_authorizations);
    const s = [...sessions.values()].at(-1);
    const obj = { id: s.id, client_reference_id: REF, payment_intent: 'pi_test_x', metadata: s.metadata };
    assert.equal((await signedWebhook('checkout.session.completed', obj, { tamper: true })).status, 400);
    assert.equal((await signedWebhook('checkout.session.completed', obj, { secret: 'whsec_wrong' })).status, 400);
    const unsigned = await fetch(`${base}/api/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(unsigned.status, 400);
    assert.equal(calls('paymentIntents.retrieve').length, 0);
    assert.equal(JSON.stringify(db.payment_authorizations), before);
  });

  test('webhook: a duplicate authorization is released with the existing cancel(id) shape', async () => {
    await readyToPay('gold');
    pis.set('pi_test_old', { id: 'pi_test_old', status: 'requires_capture', amount: 185000, metadata: { reference_id: REF } });
    db.payment_authorizations.push({ id: nextId++, reference_id: REF, package: 'gold', amount_cents: 185000, status: 'authorized', stripe_payment_intent_id: 'pi_test_old', stripe_checkout_session_id: 'cs_test_old', authorized_at: '2026-11-01T00:00:00Z', livemode: false, created_at: '2026-11-01T00:00:00Z' });
    // Simulate a pre-index legacy state: a second session reaches completion for the same booking.
    db.payment_authorizations.push({ id: nextId++, reference_id: REF, package: 'gold', amount_cents: 185000, status: 'pending', stripe_checkout_session_id: 'cs_test_e1dup', livemode: false, created_at: new Date().toISOString() });
    sessions.set('cs_test_e1dup', { id: 'cs_test_e1dup', status: 'open', amount: 185000, metadata: { reference_id: REF, package: 'gold' } });
    const res = await completeLatestSession('pi_test_new');
    assert.equal(res.status, 200, res.text);
    const cancels = calls('paymentIntents.cancel');
    assert.equal(cancels.length, 1);
    assert.equal(cancels[0].argc, 1); assert.equal(cancels[0].args[0], 'pi_test_new');
    assert.equal(rowFor('pi_test_new').status, 'duplicate_canceled');
    assert.equal(rowFor('pi_test_old').status, 'authorized');
  });

  test('webhook: a hold completed after the booking was canceled is released with cancel(id, {reason}, {idempotencyKey})', async () => {
    await readyToPay('gold');
    await post('/book/api/create-checkout-session-by-token', { token });
    db.booking_cancellations.push({ reference_id: REF, hubspot_ticket_id: 'T-1', request_count: 1, payment_outcome: null });
    const res = await completeLatestSession('pi_test_late');
    assert.equal(res.status, 200, res.text);
    const [c] = calls('paymentIntents.cancel');
    assert.equal(c.argc, 3);
    assert.deepEqual(c.args[1], { cancellation_reason: 'requested_by_customer' });
    assert.match(c.args[2].idempotencyKey, /^cancel_\d+$/);
    assert.equal(pis.get('pi_test_late').status, 'canceled');
  });
});

describe('capture and cancellation flows through the real facade', () => {
  function seedAuthorized(pi = 'pi_test_cap', amount = 185000) {
    db.quotes[0].website_tracking_status = 'Carrier Assigned';
    pis.set(pi, { id: pi, status: 'requires_capture', amount, metadata: { reference_id: REF } });
    const row = { id: nextId++, reference_id: REF, package: 'gold', amount_cents: amount, status: 'authorized', stripe_payment_intent_id: pi, stripe_checkout_session_id: `cs_test_${pi}`, authorized_at: new Date().toISOString(), livemode: false, created_at: new Date().toISOString() };
    db.payment_authorizations.push(row);
    db.booking_details.push({ reference_id: REF, status: 'payment_authorized', pending_customer_confirmation: false });
    return row;
  }
  const requestCapture = () => post('/api/integrations/hubspot-capture-request', { quote_number: REF, ticket_id: 'T-1' }, { 'X-Webhook-Secret': process.env.HUBSPOT_CAPTURE_WEBHOOK_SECRET });

  test('capture request: capture(id, {amount_to_capture}, {idempotencyKey}) passes and the hold is captured', async () => {
    const row = seedAuthorized();
    const r = await requestCapture();
    assert.equal(r.body.result, 'captured', JSON.stringify(r.body));
    const [c] = calls('paymentIntents.capture');
    assert.equal(c.argc, 3);
    assert.deepEqual(c.args[1], { amount_to_capture: 185000 });
    assert.equal(typeof c.args[2].idempotencyKey, 'string');
    assert.equal(db.payment_authorizations.find((x) => x.id === row.id).status, 'captured');
  });

  test('capture request: an ambiguous SDK error (StripeConnectionError) reaches the route unchanged, which re-checks Stripe', async () => {
    seedAuthorized();
    nextCaptureError = { error: Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' }), applied: true };
    const r = await requestCapture();
    assert.equal(r.body.result, 'captured', JSON.stringify(r.body));
    const ops = sdkCalls.map((x) => x.op);
    assert.deepEqual(ops, ['paymentIntents.capture', 'paymentIntents.retrieve'], 'ambiguous path retrieves to find the truth');
  });

  test('capture request: a definite SDK error (StripeInvalidRequestError) is not re-checked, exactly as before', async () => {
    seedAuthorized();
    nextCaptureError = { error: Object.assign(new Error('This PaymentIntent could not be captured.'), { type: 'StripeInvalidRequestError' }), applied: false };
    const r = await requestCapture();
    assert.equal(r.body.result, 'capture_failed', JSON.stringify(r.body));
    assert.equal(calls('paymentIntents.capture').length, 1);
    assert.equal(pis.get('pi_test_cap').status, 'requires_capture', 'nothing captured');
  });

  test('cancellation: an authorized hold is released with retrieve(id) then cancel(id, {reason}, {idempotencyKey})', async () => {
    const row = seedAuthorized('pi_test_rel');
    const out = await releasePaymentForCancellation(REF, { stripe: getStripeClient() });
    assert.equal(out.outcome, 'hold_released', JSON.stringify(out));
    const [rt] = calls('paymentIntents.retrieve');
    assert.equal(rt.argc, 1);
    const [c] = calls('paymentIntents.cancel');
    assert.equal(c.argc, 3);
    assert.deepEqual(c.args[2], { idempotencyKey: `cancel_${row.id}` });
  });

  test('cancellation: an unfinished checkout is closed with checkout.sessions.retrieve(id) and expire(id)', async () => {
    sessions.set('cs_test_open1', { id: 'cs_test_open1', status: 'open', payment_intent: null, metadata: { reference_id: REF, package: 'gold' } });
    db.payment_authorizations.push({ id: nextId++, reference_id: REF, package: 'gold', amount_cents: 185000, status: 'pending', stripe_checkout_session_id: 'cs_test_open1', livemode: false, created_at: new Date().toISOString() });
    const out = await releasePaymentForCancellation(REF, { stripe: getStripeClient() });
    assert.equal(out.outcome, 'checkout_closed', JSON.stringify(out));
    assert.deepEqual(sdkCalls.map((x) => [x.op, x.argc]), [['checkout.sessions.retrieve', 1], ['checkout.sessions.expire', 1]]);
  });

  test('reconciliation\'s read-only view over the facade reads, and refuses writes without reaching the SDK', async () => {
    pis.set('pi_test_ro', { id: 'pi_test_ro', status: 'requires_capture', amount: 100, metadata: {} });
    const ro = readOnlyStripe(getStripeClient());
    assert.equal((await ro.paymentIntents.retrieve('pi_test_ro')).status, 'requires_capture');
    await assert.rejects(ro.paymentIntents.capture('pi_test_ro', { amount_to_capture: 100 }, { idempotencyKey: 'k' }), /read-only/);
    await assert.rejects(ro.checkout.sessions.create({}, {}), /read-only/);
    assert.deepEqual(sdkCalls.map((x) => x.op), ['paymentIntents.retrieve']);
  });
});
