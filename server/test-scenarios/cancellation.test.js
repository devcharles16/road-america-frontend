// Booking cancellation scenarios (HubSpot Cancellation Request = Cancel -> Zapier -> backend).
//
// Runs the REAL routes (hubspotSyncRouter.js capture + cancellation, stripeWebhookRouter.js) and the
// REAL cancellation/payment modules against:
//   - an in-memory stand-in for the Supabase tables (record_cancellation_request and
//     begin_capture_unless_canceled run synchronously, the same guarantee as their advisory lock);
//   - a simulated Stripe that enforces PaymentIntent / Checkout Session rules and honours
//     idempotency keys, with switches for timeouts and outages;
//   - a simulated HubSpot ticket store (reads, option lookup, writes recorded; failure switches).
// Nothing here contacts Stripe, Supabase, HubSpot or Central Dispatch. No real holds, charges,
// refunds or emails.
//
// Run: npm run test:payments
import { test, describe, mock, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { makeRpc } from './helpers/cancellationFakes.js';

process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_only';
process.env.HUBSPOT_CAPTURE_WEBHOOK_SECRET = 'capture-secret-test-only';
process.env.HUBSPOT_CANCELLATION_WEBHOOK_SECRET = 'cancel-secret-test-only';
process.env.BOOKING_LINK_SECRET = 'booking-link-secret-test-only';
// Test-only HubSpot names (in production these come from the real portal's configuration).
process.env.HUBSPOT_CANCELLATION_REQUEST_PROPERTY = 'test_cancellation_request';
process.env.HUBSPOT_CANCELLATION_CANCEL_LABEL = 'Cancel';
process.env.HUBSPOT_CD_LISTING_ID_PROPERTY = 'test_cd_listing_id';
process.env.HUBSPOT_CD_LISTING_REMOVED_PROPERTY = 'test_cd_listing_removed';
process.env.HUBSPOT_CD_POSTING_STATUS_PROPERTY = 'test_cd_posting_status';
process.env.HUBSPOT_CD_POSTING_IDLE_VALUES = 'not_posted,posted';
process.env.HUBSPOT_CUSTOMER_CANCELED_STAGE_ID = 'test_stage_customer_canceled';

// ---------- in-memory database ----------
const db = { payment_authorizations: [], booking_details: [], quotes: [], shipments: [], booking_selections: [], booking_cancellations: [] };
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
const sessions = new Map();
const stripeCalls = [];
const idem = new Map(); // idempotency key -> stored result (Stripe replays it)
const sw = {}; // failure switches, reset per test
let captureGate = null;
class StripeInvalidRequestError extends Error { constructor(m) { super(m); this.type = 'StripeInvalidRequestError'; } }
class StripeConnectionError extends Error { constructor(m) { super(m); this.type = 'StripeConnectionError'; } }
const fakeStripe = {
  webhooks: { constructEvent: (body) => JSON.parse(Buffer.isBuffer(body) ? body.toString('utf8') : body) },
  paymentIntents: {
    async capture(id, { amount_to_capture } = {}) {
      stripeCalls.push(['capture', id]);
      if (captureGate) await captureGate;
      const pi = pis.get(id);
      if (!pi || pi.status !== 'requires_capture') throw new StripeInvalidRequestError(`cannot capture: ${pi?.status}`);
      pi.status = 'succeeded'; pi.amount_received = amount_to_capture ?? pi.amount;
      return { ...pi };
    },
    async cancel(id, params = {}, opts = {}) {
      stripeCalls.push(['cancel', id, opts.idempotencyKey]);
      if (opts.idempotencyKey && idem.has(opts.idempotencyKey)) return { ...idem.get(opts.idempotencyKey) };
      if (sw.cancelTimeoutNotApplied) throw new StripeConnectionError('timeout (not applied)');
      const pi = pis.get(id);
      if (!pi || !['requires_capture', 'requires_payment_method', 'requires_confirmation', 'requires_action'].includes(pi.status)) {
        throw new StripeInvalidRequestError(`You cannot cancel this PaymentIntent because it has a status of ${pi?.status}.`);
      }
      pi.status = 'canceled'; pi.cancellation_reason = params.cancellation_reason ?? null;
      pi.cancelCount = (pi.cancelCount || 0) + 1;
      if (opts.idempotencyKey) idem.set(opts.idempotencyKey, { ...pi });
      if (sw.cancelTimeoutAfterApplied) throw new StripeConnectionError('timeout (applied)');
      return { ...pi };
    },
    async retrieve(id) {
      stripeCalls.push(['retrieve', id]);
      if (sw.retrieveDown) throw new StripeConnectionError('Stripe unreachable');
      const pi = pis.get(id);
      if (!pi) throw new StripeInvalidRequestError('No such payment_intent');
      return { ...pi };
    },
  },
  checkout: {
    sessions: {
      async retrieve(id) { stripeCalls.push(['session.retrieve', id]); return { ...sessions.get(id) }; },
      async expire(id) {
        stripeCalls.push(['session.expire', id]);
        const s = sessions.get(id);
        if (s.status !== 'open') throw new StripeInvalidRequestError(`session is ${s.status}`);
        s.status = 'expired';
        return { ...s };
      },
    },
  },
};
const stripeActions = () => stripeCalls.filter((c) => c[0] === 'cancel' || c[0] === 'capture' || c[0] === 'session.expire');

// ---------- simulated HubSpot ----------
const CANCEL_VALUE = 'test_cancel_internal';
const tickets = new Map();
const hubspot = [];
const writes = [];
const hs = (name) => async (...args) => { hubspot.push([name, ...args]); return null; };
const realStripeClient = await import('../utils/stripeClient.js?real-for-tests');
const realHubspot = await import('../utils/hubspotTickets.js?real-for-tests');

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
    getCancellationConfig: realHubspot.getCancellationConfig,
    async findUniqueTicketIdForReference(ref) {
      const ids = [...tickets].filter(([, p]) => p.quote_number === ref).map(([id]) => id);
      return ids.length === 1 ? ids[0] : null;
    },
    async getTicketForCancellation(id) {
      hubspot.push(['getTicketForCancellation', id]);
      if (sw.hubspotReadDown) throw new Error('HubSpot read failed (HTTP 503)');
      if (!tickets.has(id)) throw new Error('HubSpot ticket read failed (HTTP 404)');
      return { id, properties: { ...tickets.get(id) } };
    },
    async getTicketOptionValueByLabel(prop, label) {
      if (prop === process.env.HUBSPOT_CANCELLATION_REQUEST_PROPERTY && label === 'Cancel') return CANCEL_VALUE;
      throw new Error(`no option ${label}`);
    },
    async writeCancellationOutcome(ticketId, ref, outcome) {
      writes.push({ ticketId, ref, ...outcome });
      if (sw.hubspotWriteDown) return { propertiesWritten: false, stageMoved: false };
      const t = tickets.get(ticketId);
      if (outcome.cardHoldStatus) t.customer_card_hold_status = outcome.cardHoldStatus;
      t.cancellation_status = outcome.cancellationStatus;
      if (outcome.moveToStageId) t.hs_pipeline_stage = outcome.moveToStageId;
      return { propertiesWritten: true, stageMoved: !!outcome.moveToStageId };
    },
  },
});
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: async () => null } });
mock.module('../notifications/adminAlerts.js', { exports: { sendRouteChangeReviewAlert: async () => null } });
mock.module('../routes/shipmentsRouter.js', { exports: { default: express.Router(), ALLOWED_STATUSES: [] } });

const { default: stripeWebhookRouter } = await import('../routes/stripeWebhookRouter.js');
const { default: hubspotSyncRouter } = await import('../routes/hubspotSyncRouter.js');
const { beginCaptureUnlessCanceled } = await import('../utils/paymentAuthorizations.js');

const app = express();
app.use('/api/stripe', stripeWebhookRouter);
app.use(express.json());
app.use('/api/integrations', hubspotSyncRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

// ---------- helpers ----------
const REF = 'RA-100400';
const TICKET = '9001';
function seedTicket(props = {}) {
  tickets.set(TICKET, {
    quote_number: REF,
    [process.env.HUBSPOT_CANCELLATION_REQUEST_PROPERTY]: CANCEL_VALUE,
    test_cd_listing_id: '',
    test_cd_listing_removed: 'false',
    test_cd_posting_status: '',
    customer_card_hold_status: 'Authorized',
    hs_pipeline_stage: 'test_stage_booked',
    ...props,
  });
}
function seedQuote(extra = {}) {
  db.quotes.push({ reference_id: REF, website_tracking_status: 'Quote Approved', gold_total_price: 1850, silver_paid_to_ra: 300, ...extra });
  db.booking_details.push({ reference_id: REF, status: 'payment_authorized' });
}
function seedAuthorization({ pi = 'pi_1', amountCents = 185000, status = 'authorized', piStatus = 'requires_capture', authorizedAt = new Date().toISOString(), extra = {} } = {}) {
  if (pi) pis.set(pi, { id: pi, status: piStatus, amount: amountCents, metadata: { reference_id: REF } });
  const row = {
    id: nextId++, reference_id: REF, package: 'gold', amount_cents: amountCents, status,
    stripe_payment_intent_id: pi, stripe_checkout_session_id: `cs_${nextId}`, authorized_at: authorizedAt,
    created_at: new Date(Date.now() + nextId).toISOString(), ...extra,
  };
  db.payment_authorizations.push(row);
  return row;
}
async function post(path, body, secret) {
  const headers = { 'content-type': 'application/json' };
  if (secret != null) headers['X-Webhook-Secret'] = secret; // null = send no secret header
  const r = await fetch(`${base}/api/integrations/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
const requestCancellation = (body = { quote_number: REF, ticket_id: TICKET }, secret = process.env.HUBSPOT_CANCELLATION_WEBHOOK_SECRET) =>
  post('hubspot-cancellation-request', body, secret);
const requestCapture = () => post('hubspot-capture-request', { quote_number: REF, ticket_id: TICKET }, process.env.HUBSPOT_CAPTURE_WEBHOOK_SECRET);
async function deliverWebhook(type, object) {
  return fetch(`${base}/api/stripe/webhook`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': 'simulated' },
    body: JSON.stringify({ id: `evt_${Math.random()}`, livemode: false, type, data: { object } }),
  });
}
const row = (id) => db.payment_authorizations.find((r) => r.id === id);
const cancellation = () => db.booking_cancellations.find((c) => c.reference_id === REF);
const ticket = () => tickets.get(TICKET);

beforeEach(() => {
  for (const t of Object.keys(db)) db[t].length = 0;
  pis.clear(); sessions.clear(); stripeCalls.length = 0; idem.clear(); hubspot.length = 0; writes.length = 0; tickets.clear();
  for (const k of Object.keys(sw)) delete sw[k];
  captureGate = null;
});

// ---------- scenarios ----------
describe('cancellation: payment hold release', () => {
  test('uncaptured hold is released once, booking completes and moves to Customer Canceled', async () => {
    seedQuote(); seedTicket(); const a = seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.status, 200);
    assert.equal(res.body.result, 'cancellation_completed');
    assert.equal(res.body.paymentResult, 'hold_released');
    assert.equal(res.body.holdReleased, true);
    assert.equal(res.body.ticketMovedToCustomerCanceled, true);
    assert.match(res.body.message, /\$1,850\.00 was released/);
    assert.equal(pis.get('pi_1').status, 'canceled');
    assert.equal(pis.get('pi_1').cancellation_reason, 'requested_by_customer');
    assert.deepEqual(stripeActions(), [['cancel', 'pi_1', `cancel_${a.id}`]]);
    assert.equal(row(a.id).status, 'canceled');
    assert.equal(ticket().customer_card_hold_status, 'Not Authorized');
    assert.equal(ticket().hs_pipeline_stage, 'test_stage_customer_canceled');
    assert.equal(cancellation().cancellation_status, 'completed');
    // A canceled booking is not reopened for a new payment, and a late webhook changes nothing.
    await deliverWebhook('payment_intent.canceled', pis.get('pi_1'));
    assert.equal(db.booking_details[0].status, 'payment_authorized');
    assert.equal(row(a.id).status, 'canceled');
  });

  test('already canceled payment: verified in Stripe, no second release, completes', async () => {
    seedQuote(); seedTicket();
    const a = seedAuthorization({ piStatus: 'canceled' }); // released in Stripe; webhook not processed yet
    pis.get('pi_1').cancellation_reason = 'requested_by_customer';
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'already_released');
    assert.equal(res.body.result, 'cancellation_completed');
    assert.equal(stripeActions().length, 0);
    assert.equal(row(a.id).status, 'canceled');

    // Same when the database already records the release.
    for (const t of Object.keys(db)) db[t].length = 0; stripeCalls.length = 0;
    seedQuote(); seedTicket({ customer_card_hold_status: 'Not Authorized' });
    seedAuthorization({ pi: 'pi_2', status: 'canceled', piStatus: 'canceled' });
    pis.get('pi_2').cancellation_reason = 'requested_by_customer';
    const again = await requestCancellation();
    assert.equal(again.body.paymentResult, 'already_released');
    assert.equal(stripeActions().length, 0);
  });

  test('expired authorization: verified expired in Stripe, nothing to release, completes', async () => {
    seedQuote(); seedTicket({ customer_card_hold_status: 'Not Authorized' });
    seedAuthorization({ status: 'expired', piStatus: 'canceled' });
    pis.get('pi_1').cancellation_reason = 'automatic';
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_expired');
    assert.equal(res.body.result, 'cancellation_completed');
    assert.ok(stripeCalls.some((c) => c[0] === 'retrieve' && c[1] === 'pi_1'), 'state verified in Stripe');
    assert.equal(stripeActions().length, 0);
  });

  test('already captured: refund review required, nothing refunded or released, ticket not moved', async () => {
    seedQuote(); seedTicket();
    const a = seedAuthorization({ status: 'captured', piStatus: 'succeeded', amountCents: 5181, extra: { captured_amount_cents: 5181, captured_at: '2026-11-20T15:00:00Z' } });
    const res = await requestCancellation();
    assert.equal(res.status, 200);
    assert.equal(res.body.result, 'action_required');
    assert.equal(res.body.paymentResult, 'refund_review_required');
    assert.equal(res.body.refundReviewRequired, true);
    assert.equal(res.body.holdReleased, false);
    assert.equal(res.body.ticketMovedToCustomerCanceled, false);
    assert.match(res.body.message, /already charged \$51\.81\. Nothing was refunded automatically/);
    assert.equal(stripeActions().length, 0);
    assert.equal(row(a.id).status, 'captured');
    assert.equal(row(a.id).captured_amount_cents, 5181);
    assert.equal(ticket().hs_pipeline_stage, 'test_stage_booked');
    assert.equal(ticket().customer_card_hold_status, 'Authorized', 'hold label not touched for a captured payment');
  });

  test('no payment ever started: completes; payment records missing: review, not completed', async () => {
    seedQuote(); db.booking_details.length = 0; seedTicket({ customer_card_hold_status: 'Not Authorized' });
    const none = await requestCancellation();
    assert.equal(none.body.paymentResult, 'no_payment');
    assert.equal(none.body.result, 'cancellation_completed');

    for (const t of Object.keys(db)) db[t].length = 0; tickets.clear(); writes.length = 0;
    seedQuote(); seedTicket({ customer_card_hold_status: 'Authorized' }); // booking_details says payment_authorized
    const missing = await requestCancellation();
    assert.equal(missing.status, 200);
    assert.equal(missing.body.paymentResult, 'payment_data_missing');
    assert.equal(missing.body.result, 'action_required');
    assert.equal(missing.body.ticketMovedToCustomerCanceled, false);
    assert.match(missing.body.message, /Payment records are incomplete/);
  });

  test('a capture that failed on amount still holds money: the cancellation releases it', async () => {
    seedQuote(); seedTicket();
    const a = seedAuthorization({ status: 'capture_failed', piStatus: 'requires_capture' });
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_released');
    assert.equal(pis.get('pi_1').status, 'canceled');
    assert.equal(row(a.id).status, 'canceled');
  });

  test('open checkout (no hold yet) is closed; a late completion webhook is released, not authorized', async () => {
    seedQuote(); seedTicket({ customer_card_hold_status: 'Not Authorized' });
    db.booking_selections.push({ reference_id: REF, package: 'gold' });
    const pending = seedAuthorization({ pi: null, status: 'pending', authorizedAt: null });
    sessions.set(pending.stripe_checkout_session_id, { id: pending.stripe_checkout_session_id, status: 'open' });
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'checkout_closed');
    assert.equal(res.body.result, 'cancellation_completed');
    assert.equal(sessions.get(pending.stripe_checkout_session_id).status, 'expired');
    assert.equal(row(pending.id).status, 'failed');
  });

  test('webhook guard: a checkout completed after the cancellation was recorded is released immediately', async () => {
    seedQuote(); seedTicket({ customer_card_hold_status: 'Not Authorized' });
    db.booking_details[0].status = 'ready_for_payment';
    db.booking_selections.push({ reference_id: REF, package: 'gold' });
    db.booking_cancellations.push({ reference_id: REF, request_count: 1, payment_outcome: 'no_payment' });
    const pending = seedAuthorization({ pi: 'pi_late', status: 'pending', authorizedAt: null });
    await deliverWebhook('checkout.session.completed', { id: pending.stripe_checkout_session_id, client_reference_id: REF, payment_intent: 'pi_late' });
    assert.equal(pis.get('pi_late').status, 'canceled');
    assert.equal(row(pending.id).status, 'canceled');
    assert.ok(!hubspot.some(([n, , s]) => n === 'syncCardHoldStatusToHubspot' && s === 'Authorized'), 'never shown as Authorized');
    assert.equal(db.booking_details[0].status, 'ready_for_payment', 'not locked as paid');
  });
});

describe('cancellation: duplicates, races and uncertain results', () => {
  test('duplicate request after completion repeats no Stripe action and returns the same result', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    const first = await requestCancellation();
    const callsAfterFirst = stripeCalls.length;
    const second = await requestCancellation();
    assert.equal(second.status, 200);
    assert.equal(second.body.result, 'cancellation_completed');
    assert.equal(second.body.paymentResult, first.body.paymentResult);
    assert.equal(stripeCalls.length, callsAfterFirst, 'no Stripe call at all on the duplicate');
    assert.equal(pis.get('pi_1').cancelCount, 1);
    assert.equal(cancellation().request_count, 2);
  });

  test('two simultaneous cancellation requests release the hold exactly once', async () => {
    seedQuote(); seedTicket(); const a = seedAuthorization();
    const [r1, r2] = await Promise.all([requestCancellation(), requestCancellation()]);
    assert.equal(pis.get('pi_1').cancelCount, 1, 'one effective release');
    assert.equal(row(a.id).status, 'canceled');
    for (const r of [r1, r2]) {
      assert.equal(r.status, 200);
      assert.ok(['hold_released', 'already_released'].includes(r.body.paymentResult));
    }
    assert.equal(stripeActions().filter((c) => c[0] === 'capture').length, 0);
  });

  test('cancellation first: a later capture request is refused before Stripe', async () => {
    seedQuote({ website_tracking_status: 'Quote Approved' }); seedTicket(); seedAuthorization();
    await requestCancellation();
    seedAuthorization({ pi: 'pi_new' }); // even if a new hold existed, capture stays blocked
    db.quotes[0].website_tracking_status = 'Carrier Assigned';
    const cap = await requestCapture();
    assert.equal(cap.status, 409);
    assert.equal(cap.body.result, 'cancellation_requested');
    assert.equal(stripeCalls.filter((c) => c[0] === 'capture').length, 0);
    assert.ok(hubspot.some(([n, , o]) => n === 'finalizeCaptureOutcome' && o.result === 'cancellation_requested'));
    // The atomic claim itself is blocked too (covers a request that passed the first check).
    assert.deepEqual(await beginCaptureUnlessCanceled(REF), { blocked: true, claimed: null });
  });

  test('capture in flight: cancellation never claims a release; once captured it reports refund review', async () => {
    seedQuote({ website_tracking_status: 'Carrier Assigned' }); seedTicket(); db.booking_details[0].status = 'payment_authorized';
    const a = seedAuthorization();
    let release; captureGate = new Promise((r) => { release = r; });
    const capturing = requestCapture();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(row(a.id).status, 'capturing');

    const during = await requestCancellation();
    assert.equal(during.status, 409);
    assert.equal(during.body.result, 'retry_later');
    assert.equal(during.body.paymentResult, 'capture_in_progress');
    assert.equal(during.body.holdReleased, false);
    assert.equal(stripeCalls.filter((c) => c[0] === 'cancel').length, 0, 'no release attempted on a capturing row');

    release();
    assert.equal((await capturing).body.result, 'captured');
    const later = await requestCancellation();
    assert.equal(later.body.paymentResult, 'refund_review_required');
    assert.equal(later.body.result, 'action_required');
    assert.equal(row(a.id).status, 'captured');
    assert.equal(later.body.ticketMovedToCustomerCanceled, false);
  });

  test('Stripe timeout after the release was applied: confirmed by retrieve, reported released', async () => {
    seedQuote(); seedTicket(); const a = seedAuthorization();
    sw.cancelTimeoutAfterApplied = true;
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_released');
    assert.equal(res.body.result, 'cancellation_completed');
    assert.equal(row(a.id).status, 'canceled');
  });

  test('Stripe timeout and Stripe unreachable: uncertain, retryable, then a safe retry releases once', async () => {
    seedQuote(); seedTicket(); const a = seedAuthorization();
    sw.cancelTimeoutNotApplied = true; sw.retrieveDown = false;
    // First retrieve succeeds, cancel times out, follow-up retrieve fails.
    const realRetrieve = fakeStripe.paymentIntents.retrieve;
    let n = 0;
    fakeStripe.paymentIntents.retrieve = async (id) => { n += 1; if (n > 1) throw new StripeConnectionError('down'); return realRetrieve(id); };
    const first = await requestCancellation();
    fakeStripe.paymentIntents.retrieve = realRetrieve;
    assert.equal(first.status, 409);
    assert.equal(first.body.result, 'retry_later');
    assert.equal(first.body.paymentResult, 'release_uncertain');
    assert.equal(first.body.holdReleased, false);
    assert.equal(row(a.id).status, 'cancel_uncertain');
    assert.equal(ticket().hs_pipeline_stage, 'test_stage_booked');
    assert.equal(cancellation().payment_outcome, 'release_uncertain');

    sw.cancelTimeoutNotApplied = false;
    const retry = await requestCancellation();
    assert.equal(retry.status, 200);
    assert.equal(retry.body.paymentResult, 'hold_released');
    assert.equal(pis.get('pi_1').cancelCount, 1);
    assert.equal(row(a.id).status, 'canceled');
  });

  test('Stripe success then HubSpot failure: 502, and the retry re-syncs HubSpot without any Stripe call', async () => {
    seedQuote(); seedTicket(); const a = seedAuthorization();
    sw.hubspotWriteDown = true;
    const first = await requestCancellation();
    assert.equal(first.status, 502);
    assert.equal(first.body.result, 'hubspot_sync_failed');
    assert.equal(first.body.paymentResult, 'hold_released');
    assert.equal(row(a.id).status, 'canceled');
    assert.equal(cancellation().payment_outcome, 'hold_released');

    sw.hubspotWriteDown = false;
    const before = stripeCalls.length;
    const retry = await requestCancellation();
    assert.equal(retry.status, 200);
    assert.equal(retry.body.result, 'cancellation_completed');
    assert.equal(stripeCalls.length, before, 'no Stripe call on retry');
    assert.equal(pis.get('pi_1').cancelCount, 1);
    assert.equal(ticket().hs_pipeline_stage, 'test_stage_customer_canceled');
  });
});

describe('cancellation: request validation', () => {
  test('missing or wrong secret: 401, nothing read or changed', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    assert.equal((await requestCancellation(undefined, null)).status, 401);
    assert.equal((await requestCancellation(undefined, 'wrong')).status, 401);
    assert.equal((await requestCancellation(undefined, process.env.HUBSPOT_CAPTURE_WEBHOOK_SECRET)).status, 401, 'capture secret is not accepted');
    assert.equal(hubspot.length, 0);
    assert.equal(stripeCalls.length, 0);
    assert.equal(db.booking_cancellations.length, 0);
  });

  test('ticket belongs to another reference: 409, nothing changed', async () => {
    seedQuote(); seedTicket({ quote_number: 'RA-100999' }); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.status, 409);
    assert.equal(res.body.result, 'ticket_reference_mismatch');
    assert.equal(stripeCalls.length, 0);
    assert.equal(db.booking_cancellations.length, 0);
    assert.equal(writes.length, 0);
  });

  test('ticket no longer says Cancel: 409, nothing changed', async () => {
    seedQuote(); seedTicket({ [process.env.HUBSPOT_CANCELLATION_REQUEST_PROPERTY]: 'test_not_requested' }); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.status, 409);
    assert.equal(res.body.result, 'cancellation_not_requested');
    assert.equal(stripeCalls.length, 0);
    assert.equal(db.booking_cancellations.length, 0);
  });

  test('invalid reference or ticket id: 400; HubSpot unreadable: 502; nothing changed', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    assert.equal((await requestCancellation({ quote_number: 'nope', ticket_id: TICKET })).status, 400);
    assert.equal((await requestCancellation({ quote_number: REF, ticket_id: 'abc' })).status, 400);
    sw.hubspotReadDown = true;
    const down = await requestCancellation();
    assert.equal(down.status, 502);
    assert.equal(down.body.result, 'hubspot_unavailable');
    assert.equal(stripeCalls.length, 0);
    assert.equal(db.booking_cancellations.length, 0);
  });

  test('ticket id omitted: resolved by Quote Number', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    const res = await requestCancellation({ quote_number: REF });
    assert.equal(res.body.ticketId, TICKET);
    assert.equal(res.body.result, 'cancellation_completed');
  });
});

describe('cancellation: Central Dispatch and carrier dependencies', () => {
  test('listing present: hold released but not completed; Listing ID kept; completes after staff confirm removal', async () => {
    seedQuote(); seedTicket({ test_cd_listing_id: 'CD-778899', test_cd_posting_status: 'posted' }); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_released');
    assert.equal(res.body.listingResult, 'listing_removal_required');
    assert.equal(res.body.result, 'action_required');
    assert.equal(res.body.ticketMovedToCustomerCanceled, false);
    assert.match(res.body.message, /listing CD-778899 is still active/);
    assert.equal(ticket().test_cd_listing_id, 'CD-778899');
    assert.ok(writes.every((w) => !('test_cd_listing_id' in w)), 'Listing ID never written');

    ticket().test_cd_listing_removed = 'true';
    const before = stripeCalls.length;
    const done = await requestCancellation();
    assert.equal(done.body.result, 'cancellation_completed');
    assert.equal(done.body.listingResult, 'listing_removed');
    assert.equal(stripeCalls.length, before, 'payment not re-processed');
    assert.equal(ticket().test_cd_listing_id, 'CD-778899');
  });

  test('posting in progress or uncertain: not completed', async () => {
    seedQuote(); seedTicket({ test_cd_posting_status: 'posting_in_progress' }); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.body.listingResult, 'posting_unresolved');
    assert.equal(res.body.result, 'action_required');
    assert.equal(res.body.ticketMovedToCustomerCanceled, false);
  });

  test('carrier assigned: not completed (carrier cancellation is not automated)', async () => {
    seedQuote({ website_tracking_status: 'Carrier Assigned' }); seedTicket(); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_released');
    assert.equal(res.body.listingResult, 'carrier_cancellation_required');
    assert.equal(res.body.result, 'action_required');
    assert.equal(res.body.ticketMovedToCustomerCanceled, false);
  });

  test('listing/posting properties not configured: never completes automatically', async () => {
    const saved = process.env.HUBSPOT_CD_POSTING_STATUS_PROPERTY;
    delete process.env.HUBSPOT_CD_POSTING_STATUS_PROPERTY;
    try {
      seedQuote(); seedTicket(); seedAuthorization();
      const res = await requestCancellation();
      assert.equal(res.body.listingResult, 'listing_state_unknown');
      assert.equal(res.body.result, 'action_required');
      assert.equal(res.body.ticketMovedToCustomerCanceled, false);
    } finally {
      process.env.HUBSPOT_CD_POSTING_STATUS_PROPERTY = saved;
    }
  });
});
