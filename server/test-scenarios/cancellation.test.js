// Booking cancellation scenarios (HubSpot Cancellation Request = Cancel -> Zapier -> backend).
//
// Runs the REAL routes (hubspotSyncRouter.js capture + cancellation, stripeWebhookRouter.js) and the
// REAL cancellation/payment modules against:
//   - an in-memory stand-in for the Supabase tables (record_cancellation_request and
//     begin_capture_unless_canceled run synchronously, the same guarantee as their advisory lock);
//   - a simulated Stripe that enforces PaymentIntent / Checkout Session rules and honours
//     idempotency keys, with switches for timeouts and outages;
//   - a simulated HubSpot ticket store (reads, option lookup, writes recorded; failure switches;
//     a hook to change the ticket between the first and the final read).
// Nothing here contacts Stripe, Supabase, HubSpot or Central Dispatch. No real holds, charges,
// refunds, listings or emails. All HubSpot names/values below are test-only placeholders.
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
// No HubSpot name/stage overrides: the VERIFIED defaults in utils/hubspotTickets.js are used.
const CONFIG_VARS = [
  'HUBSPOT_CANCELLATION_REQUEST_PROPERTY', 'HUBSPOT_CANCELLATION_CANCEL_LABEL', 'HUBSPOT_CD_LISTING_ID_PROPERTY',
  'HUBSPOT_CD_POSTING_STATUS_PROPERTY', 'HUBSPOT_CD_POSTING_NEVER_POSTED_VALUES', 'HUBSPOT_PRE_ASSIGNMENT_STAGE_IDS',
  'HUBSPOT_CARRIER_ASSIGNED_STAGE_IDS', 'HUBSPOT_CARRIER_ASSIGNMENT_FIELDS',
];
function resetEnv() {
  for (const k of CONFIG_VARS) delete process.env[k];
}
// Verified "Road America - Lead Intake" stage ids.
const STAGE = {
  quoteSent: '1130078584', invoicePaid: '1130078588', postedToLoadBoard: '1232239133',
  assignedDispatched: '1130078589', pickedUp: '1232265531', delivered: '1130078590',
  followUp: '1130078585', deadLead: '1152634548', customerCanceled: '1264213000', ticketClosed: '1129719715',
  otherPipelineAssigned: '1283142502',
};
resetEnv();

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
const idem = new Map();
const sw = {};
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
const CANCEL_VALUE = 'Cancel';
const tickets = new Map();
const hubspot = [];
const writes = [];
let ticketReads = 0;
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
      ticketReads += 1;
      hubspot.push(['getTicketForCancellation', id]);
      if (sw.onTicketRead) sw.onTicketRead(ticketReads, tickets.get(id));
      if (sw.hubspotReadDown) throw new Error('HubSpot read failed (HTTP 503)');
      if (!tickets.has(id)) throw new Error('HubSpot ticket read failed (HTTP 404)');
      return { id, properties: { ...tickets.get(id) } };
    },
    async getTicketOptionValueByLabel(prop, label) {
      if (prop === 'cancellation_request' && label === 'Cancel') return CANCEL_VALUE;
      throw new Error(`no option ${label}`);
    },
    async writeCancellationOutcome(ticketId, ref, outcome) {
      writes.push({ ticketId, ref, ...outcome });
      if (sw.hubspotWriteDown) return { propertiesWritten: false };
      const t = tickets.get(ticketId);
      if (outcome.cardHoldStatus) t.customer_card_hold_status = outcome.cardHoldStatus;
      t.cancellation_status = outcome.cancellationStatus;
      t.cancellation_result = outcome.message;
      return { propertiesWritten: true };
    },
  },
});
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: async () => null } });
mock.module('../notifications/adminAlerts.js', { exports: { sendRouteChangeReviewAlert: async () => null } });
mock.module('../routes/shipmentsRouter.js', { exports: { default: express.Router(), ALLOWED_STATUSES: [] } });

const { default: stripeWebhookRouter } = await import('../routes/stripeWebhookRouter.js');
const { default: hubspotSyncRouter } = await import('../routes/hubspotSyncRouter.js');
const { beginCaptureUnlessCanceled } = await import('../utils/paymentAuthorizations.js');
const { assessCarrierState, assessListingState } = await import('../utils/cancellationFlow.js');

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
const REQ = () => 'cancellation_request';
function seedTicket(props = {}) {
  tickets.set(TICKET, {
    quote_number: REF,
    cancellation_request: CANCEL_VALUE,
    central_dispatch_listing_id: '',
    central_dispatch_posting_status: 'Not Posted',
    customer_card_hold_status: 'Authorized',
    hs_pipeline_stage: STAGE.invoicePaid,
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
// "Not completed": the backend never reported Completed (so the HubSpot workflow would not move it).
const notMoved = (res) => {
  assert.notEqual(res.body.result, 'cancellation_completed');
  assert.notEqual(res.body.cancellationStatus, 'completed');
  assert.notEqual(ticket().cancellation_status, 'completed');
};

beforeEach(() => {
  for (const t of Object.keys(db)) db[t].length = 0;
  pis.clear(); sessions.clear(); stripeCalls.length = 0; idem.clear(); hubspot.length = 0; writes.length = 0; tickets.clear();
  for (const k of Object.keys(sw)) delete sw[k];
  captureGate = null; ticketReads = 0;
  resetEnv();
});

// ---------- scenarios ----------
describe('cancellation: payment hold release', () => {
  test('uncaptured hold is released once; Cancellation Status = completed; the server never moves the stage', async () => {
    seedQuote(); seedTicket(); const a = seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.status, 200);
    assert.equal(res.body.result, 'cancellation_completed');
    assert.equal(res.body.nextAction, 'none');
    assert.equal(res.body.paymentResult, 'hold_released');
    assert.equal(res.body.listingResult, 'no_listing');
    assert.equal(res.body.carrierResult, 'carrier_not_assigned');
    assert.equal(res.body.cancellationStatus, 'completed');
    assert.equal(res.body.ticketMovedToCustomerCanceled, undefined, 'no stage field: the workflow moves the ticket');
    assert.match(res.body.message, /\$1,850\.00 was released/);
    assert.equal(pis.get('pi_1').cancellation_reason, 'requested_by_customer');
    assert.deepEqual(stripeActions(), [['cancel', 'pi_1', `cancel_${a.id}`]]);
    assert.equal(row(a.id).status, 'canceled');
    assert.equal(ticket().customer_card_hold_status, 'Not Authorized');
    assert.equal(ticket().cancellation_status, 'completed');
    assert.equal(ticket().hs_pipeline_stage, STAGE.invoicePaid, 'stage untouched by the server');
    assert.ok(writes.every((w) => !('moveToStageId' in w) && !('hs_pipeline_stage' in w)));
    assert.equal(ticketReads, 2, 'first read + final read before reporting completed');
    await deliverWebhook('payment_intent.canceled', pis.get('pi_1'));
    assert.equal(db.booking_details[0].status, 'payment_authorized', 'canceled booking not reopened for payment');
  });

  test('already canceled payment: verified in Stripe, no second release', async () => {
    seedQuote(); seedTicket();
    const a = seedAuthorization({ piStatus: 'canceled' });
    pis.get('pi_1').cancellation_reason = 'requested_by_customer';
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'already_released');
    assert.equal(res.body.result, 'cancellation_completed');
    assert.equal(stripeActions().length, 0);
    assert.equal(row(a.id).status, 'canceled');
  });

  test('expired authorization: verified expired in Stripe, nothing to release', async () => {
    seedQuote(); seedTicket({ customer_card_hold_status: 'Not Authorized' });
    seedAuthorization({ status: 'expired', piStatus: 'canceled' });
    pis.get('pi_1').cancellation_reason = 'automatic';
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_expired');
    assert.equal(res.body.result, 'cancellation_completed');
    assert.ok(stripeCalls.some((c) => c[0] === 'retrieve' && c[1] === 'pi_1'));
    assert.equal(stripeActions().length, 0);
  });

  test('already captured: refund review, nothing refunded or released, staff task, not moved', async () => {
    seedQuote(); seedTicket();
    const a = seedAuthorization({ status: 'captured', piStatus: 'succeeded', amountCents: 5181, extra: { captured_amount_cents: 5181, captured_at: '2026-11-20T15:00:00Z' } });
    const res = await requestCancellation();
    assert.equal(res.status, 200);
    assert.equal(res.body.result, 'action_required');
    assert.equal(res.body.nextAction, 'staff_task');
    assert.equal(res.body.paymentResult, 'refund_review_required');
    assert.match(res.body.message, /already charged \$51\.81\. Nothing was refunded automatically/);
    assert.equal(stripeActions().length, 0);
    assert.equal(row(a.id).status, 'captured');
    notMoved(res);
    assert.equal(ticket().customer_card_hold_status, 'Authorized');
  });

  test('no payment ever started completes; missing payment records do not', async () => {
    seedQuote(); db.booking_details.length = 0; seedTicket({ customer_card_hold_status: 'Not Authorized' });
    const none = await requestCancellation();
    assert.equal(none.body.paymentResult, 'no_payment');
    assert.equal(none.body.result, 'cancellation_completed');

    for (const t of Object.keys(db)) db[t].length = 0; tickets.clear();
    seedQuote(); seedTicket({ customer_card_hold_status: 'Authorized' });
    const missing = await requestCancellation();
    assert.equal(missing.body.paymentResult, 'payment_data_missing');
    assert.equal(missing.body.nextAction, 'staff_task');
    notMoved(missing);
  });

  test('a capture that failed on amount still holds money: the cancellation releases it', async () => {
    seedQuote(); seedTicket();
    const a = seedAuthorization({ status: 'capture_failed', piStatus: 'requires_capture' });
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_released');
    assert.equal(row(a.id).status, 'canceled');
  });

  test('open checkout (no hold yet) is closed', async () => {
    seedQuote(); seedTicket({ customer_card_hold_status: 'Not Authorized' });
    const pending = seedAuthorization({ pi: null, status: 'pending', authorizedAt: null });
    sessions.set(pending.stripe_checkout_session_id, { id: pending.stripe_checkout_session_id, status: 'open' });
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'checkout_closed');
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
    assert.ok(!hubspot.some(([n, , s]) => n === 'syncCardHoldStatusToHubspot' && s === 'Authorized'));
    assert.equal(db.booking_details[0].status, 'ready_for_payment');
  });
});

describe('cancellation: duplicates, races and uncertain results', () => {
  test('duplicate request after completion (workflow already moved the ticket): stays completed, nothing written', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    await requestCancellation();
    ticket().hs_pipeline_stage = STAGE.customerCanceled; // what the HubSpot workflow does next
    const calls = stripeCalls.length; const w = writes.length;
    const second = await requestCancellation();
    assert.equal(second.status, 200);
    assert.equal(second.body.result, 'cancellation_completed');
    assert.equal(second.body.paymentResult, 'hold_released');
    assert.equal(stripeCalls.length, calls);
    assert.equal(writes.length, w, 'nothing written again');
    assert.equal(cancellation().request_count, 2);
  });

  test('two simultaneous cancellation requests release the hold exactly once', async () => {
    seedQuote(); seedTicket(); const a = seedAuthorization();
    const [r1, r2] = await Promise.all([requestCancellation(), requestCancellation()]);
    assert.equal(pis.get('pi_1').cancelCount, 1);
    assert.equal(row(a.id).status, 'canceled');
    for (const r of [r1, r2]) {
      assert.equal(r.status, 200);
      assert.ok(['hold_released', 'already_released'].includes(r.body.paymentResult));
    }
  });

  test('cancellation first: a later capture request is refused before Stripe', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    await requestCancellation();
    seedAuthorization({ pi: 'pi_new' });
    db.quotes[0].website_tracking_status = 'Carrier Assigned';
    const cap = await requestCapture();
    assert.equal(cap.status, 409);
    assert.equal(cap.body.result, 'cancellation_requested');
    assert.equal(stripeCalls.filter((c) => c[0] === 'capture').length, 0);
    assert.deepEqual(await beginCaptureUnlessCanceled(REF), { blocked: true, claimed: null });
  });

  test('capture in flight: 200 retry_later, no release; once captured: refund review', async () => {
    seedQuote({ website_tracking_status: 'Carrier Assigned' }); seedTicket();
    const a = seedAuthorization();
    let release; captureGate = new Promise((r) => { release = r; });
    const capturing = requestCapture();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(row(a.id).status, 'capturing');
    const during = await requestCancellation();
    assert.equal(during.status, 200);
    assert.equal(during.body.result, 'action_required', 'carrier assigned, so not a pure retry');
    assert.equal(during.body.paymentResult, 'capture_in_progress');
    assert.equal(stripeCalls.filter((c) => c[0] === 'cancel').length, 0);
    release();
    assert.equal((await capturing).body.result, 'captured');
    const later = await requestCancellation();
    assert.equal(later.body.paymentResult, 'refund_review_required');
    assert.equal(row(a.id).status, 'captured');
    notMoved(later);
  });

  test('Stripe timeout after the release was applied: confirmed by retrieve', async () => {
    seedQuote(); seedTicket(); const a = seedAuthorization();
    sw.cancelTimeoutAfterApplied = true;
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_released');
    assert.equal(res.body.result, 'cancellation_completed');
    assert.equal(row(a.id).status, 'canceled');
  });

  test('Stripe timeout and unreachable: 200 retry_later; a safe retry releases once', async () => {
    seedQuote(); seedTicket(); const a = seedAuthorization();
    sw.cancelTimeoutNotApplied = true;
    const realRetrieve = fakeStripe.paymentIntents.retrieve;
    let n = 0;
    fakeStripe.paymentIntents.retrieve = async (id) => { n += 1; if (n > 1) throw new StripeConnectionError('down'); return realRetrieve(id); };
    const first = await requestCancellation();
    fakeStripe.paymentIntents.retrieve = realRetrieve;
    assert.equal(first.status, 200);
    assert.equal(first.body.result, 'retry_later');
    assert.equal(first.body.nextAction, 'retry_later');
    assert.equal(first.body.paymentResult, 'release_uncertain');
    assert.equal(row(a.id).status, 'cancel_uncertain');
    notMoved(first);
    sw.cancelTimeoutNotApplied = false;
    const retry = await requestCancellation();
    assert.equal(retry.body.paymentResult, 'hold_released');
    assert.equal(pis.get('pi_1').cancelCount, 1);
  });

  test('Stripe success then HubSpot failure: 502; retry re-syncs without any Stripe call', async () => {
    seedQuote(); seedTicket(); const a = seedAuthorization();
    sw.hubspotWriteDown = true;
    const first = await requestCancellation();
    assert.equal(first.status, 502);
    assert.equal(first.body.result, 'hubspot_sync_failed');
    assert.equal(first.body.paymentResult, 'hold_released');
    assert.equal(row(a.id).status, 'canceled');
    assert.notEqual(cancellation().cancellation_status, 'completed', 'not recorded as completed when HubSpot was not updated');
    sw.hubspotWriteDown = false;
    const before = stripeCalls.length;
    const retry = await requestCancellation();
    assert.equal(retry.body.result, 'cancellation_completed');
    assert.equal(stripeCalls.length, before);
  });

  test('COMBINED: release ok, HubSpot write fails, listing + carrier change, retry keeps payment result and refuses completion', async () => {
    seedQuote(); seedTicket(); const a = seedAuthorization();
    sw.hubspotWriteDown = true;
    const first = await requestCancellation();
    assert.equal(first.status, 502);
    assert.equal(first.body.paymentResult, 'hold_released');
    // Meanwhile a (test-only) listing id lands and the ticket moves to a carrier-assigned stage.
    ticket().central_dispatch_listing_id = 'CD-TEST-0001';
    ticket().central_dispatch_posting_status = 'Posted';
    ticket().hs_pipeline_stage = STAGE.assignedDispatched;
    sw.hubspotWriteDown = false;
    const before = stripeCalls.length;
    const retry = await requestCancellation();
    assert.equal(retry.status, 200);
    assert.equal(retry.body.result, 'action_required');
    assert.equal(retry.body.nextAction, 'staff_task');
    assert.equal(retry.body.paymentResult, 'hold_released', 'payment result preserved');
    assert.equal(retry.body.listingResult, 'listing_removal_required');
    assert.equal(retry.body.carrierResult, 'carrier_cancellation_required');
    assert.equal(stripeCalls.length, before, 'no Stripe call on retry');
    assert.equal(pis.get('pi_1').cancelCount, 1);
    assert.equal(row(a.id).status, 'canceled');
    notMoved(retry);
    assert.equal(ticket().central_dispatch_listing_id, 'CD-TEST-0001', 'Listing ID untouched');
  });
});

describe('cancellation: final read before moving the ticket', () => {
  test('posting starts between the first and final read: not moved', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    sw.onTicketRead = (n, t) => { if (n === 2) t.central_dispatch_posting_status = 'Posting'; };
    const res = await requestCancellation();
    assert.equal(res.body.result, 'action_required');
    assert.equal(res.body.listingResult, 'posting_unresolved');
    assert.equal(res.body.paymentResult, 'hold_released');
    notMoved(res);
  });

  test('stage changes between reads: not moved, explained', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    sw.onTicketRead = (n, t) => { if (n === 2) t.hs_pipeline_stage = STAGE.quoteSent; };
    const res = await requestCancellation();
    assert.equal(res.body.result, 'action_required');
    assert.match(res.body.message, /the ticket stage changed/);
    notMoved(res);
  });

  test('Cancel is withdrawn between reads: not moved', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    sw.onTicketRead = (n, t) => { if (n === 2) t[REQ()] = 'Not Requested'; };
    const res = await requestCancellation();
    assert.match(res.body.message, /no longer "Cancel"/);
    notMoved(res);
  });

  test('final read fails: 502, not moved, payment kept', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    sw.onTicketRead = (n) => { if (n === 2) sw.hubspotReadDown = true; };
    const res = await requestCancellation();
    assert.equal(res.status, 502);
    assert.equal(res.body.result, 'hubspot_unavailable');
    assert.equal(res.body.paymentResult, 'hold_released');
    notMoved(res);
  });
});

describe('cancellation: Central Dispatch posting state', () => {
  for (const [label, props] of [
    ['blank posting status', { central_dispatch_posting_status: '' }],
    ['Posting', { central_dispatch_posting_status: 'Posting' }],
    ['Posted without a Listing ID', { central_dispatch_posting_status: 'Posted' }],
    ['Failed', { central_dispatch_posting_status: 'Failed' }],
    ['unknown value', { central_dispatch_posting_status: 'Something Else' }],
  ]) {
    test(`${label}: unresolved, hold still released, not moved`, async () => {
      seedQuote(); seedTicket(props); seedAuthorization();
      const res = await requestCancellation();
      assert.equal(res.status, 200);
      assert.equal(res.body.listingResult, 'posting_unresolved');
      assert.equal(res.body.paymentResult, 'hold_released');
      assert.equal(res.body.nextAction, 'staff_task');
      assert.match(res.body.message, /may exist in Central Dispatch without a saved ID/);
      notMoved(res);
    });
  }

  test('Listing ID recorded: removal required on every request; Listing ID never written', async () => {
    seedQuote(); seedTicket({ central_dispatch_listing_id: 'CD-TEST-0002', central_dispatch_posting_status: 'Posted' }); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.body.listingResult, 'listing_removal_required');
    notMoved(res);
    const again = await requestCancellation();
    assert.equal(again.body.listingResult, 'listing_removal_required');
    notMoved(again);
    assert.equal(ticket().central_dispatch_listing_id, 'CD-TEST-0002');
    assert.ok(writes.every((w) => !('central_dispatch_listing_id' in w)));
  });

  test('"Not Posted" value not configured: unknown, never completes', async () => {
    process.env.HUBSPOT_CD_POSTING_NEVER_POSTED_VALUES = ''; // explicitly disabled
    seedQuote(); seedTicket(); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.body.listingResult, 'listing_state_unknown');
    notMoved(res);
  });

  test('pure: only the configured Not Posted value qualifies', () => {
    const cfg = { listingIdProperty: 'id', postingStatusProperty: 'ps', postingNeverPostedValues: ['np'] };
    assert.equal(assessListingState({ id: '', ps: 'np' }, cfg).outcome, 'no_listing');
    for (const ps of ['', 'posting', 'posted', 'failed', 'Not Posted']) {
      assert.equal(assessListingState({ id: '', ps }, cfg).outcome, 'posting_unresolved', ps);
    }
    assert.equal(assessListingState({ id: '313', ps: 'np' }, cfg).outcome, 'listing_removal_required');
  });
});

describe('cancellation: verified HubSpot configuration', () => {
  test('defaults are the verified portal values; empty env disables, never falls back silently', () => {
    const c = realHubspot.getCancellationConfig({});
    assert.equal(c.requestProperty, 'cancellation_request');
    assert.equal(c.listingIdProperty, 'central_dispatch_listing_id');
    assert.equal(c.postingStatusProperty, 'central_dispatch_posting_status');
    assert.deepEqual(c.postingNeverPostedValues, ['Not Posted']);
    assert.deepEqual(c.carrierAssignedStageIds, [STAGE.assignedDispatched, STAGE.pickedUp, STAGE.delivered]);
    assert.ok(c.preAssignmentStageIds.includes(STAGE.invoicePaid));
    assert.equal(c.customerCanceledStageId, undefined, 'no stage-move configuration');
    const off = realHubspot.getCancellationConfig({ HUBSPOT_CD_POSTING_NEVER_POSTED_VALUES: '', HUBSPOT_PRE_ASSIGNMENT_STAGE_IDS: '' });
    assert.deepEqual(off.postingNeverPostedValues, []);
    assert.deepEqual(off.preAssignmentStageIds, []);
    assert.equal(realHubspot.CANCELLATION_STATUS_VALUES.completed, 'completed');
  });

  test('Lead Intake stages: before assignment / assigned and later / unknown', () => {
    const c = realHubspot.getCancellationConfig({});
    const at = (stage) => assessCarrierState({ hs_pipeline_stage: stage }, c, null).outcome;
    for (const s of ['1129719714', STAGE.quoteSent, '1130078586', '1331037006', '1130078587', STAGE.invoicePaid, STAGE.postedToLoadBoard]) {
      assert.equal(at(s), 'carrier_not_assigned', s);
    }
    for (const s of [STAGE.assignedDispatched, STAGE.pickedUp, STAGE.delivered]) assert.equal(at(s), 'carrier_cancellation_required', s);
    for (const s of [STAGE.followUp, STAGE.deadLead, STAGE.customerCanceled, STAGE.ticketClosed, STAGE.otherPipelineAssigned, '']) {
      assert.equal(at(s), 'carrier_state_unknown', s || 'blank');
    }
  });

  test('Posted to load board with a recorded Listing ID is not completed (listing removal required)', async () => {
    seedQuote(); seedTicket({ hs_pipeline_stage: STAGE.postedToLoadBoard, central_dispatch_listing_id: 'CD-TEST-0003', central_dispatch_posting_status: 'Posted' });
    seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.body.carrierResult, 'carrier_not_assigned');
    assert.equal(res.body.listingResult, 'listing_removal_required');
    notMoved(res);
  });

  test('Follow-Up stage (unclassified) is not completed', async () => {
    seedQuote(); seedTicket({ hs_pipeline_stage: STAGE.followUp }); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.body.carrierResult, 'carrier_state_unknown');
    assert.equal(res.body.paymentResult, 'hold_released');
    notMoved(res);
  });
});

describe('cancellation: carrier assignment', () => {
  const cfg = (over = {}) => ({
    preAssignmentStageIds: ['pre'],
    carrierAssignedStageIds: ['assigned', 'dispatched'],
    carrierAssignmentFields: [
      { property: 'b', type: 'boolean', blank: 'unknown', assigned: [], notAssigned: [] },
      { property: 'e', type: 'enumeration', blank: 'unknown', assigned: ['yes'], notAssigned: ['not_assigned'] },
      { property: 't', type: 'text', blank: 'not_assigned', assigned: [], notAssigned: [] },
    ],
    carrierAssignmentFieldsError: null,
    ...over,
  });
  const clear = { hs_pipeline_stage: 'pre', b: 'false', e: 'not_assigned', t: '' };

  test('pure: boolean false, "Not Assigned" and blank-allowed text are not assignments', () => {
    assert.equal(assessCarrierState(clear, cfg(), 'Quote Approved').outcome, 'carrier_not_assigned');
  });
  test('pure: each source alone can report an assignment', () => {
    assert.equal(assessCarrierState({ ...clear, hs_pipeline_stage: 'dispatched' }, cfg(), null).outcome, 'carrier_cancellation_required');
    assert.equal(assessCarrierState({ ...clear, b: 'true' }, cfg(), null).outcome, 'carrier_cancellation_required');
    assert.equal(assessCarrierState({ ...clear, e: 'yes' }, cfg(), null).outcome, 'carrier_cancellation_required');
    assert.equal(assessCarrierState({ ...clear, t: 'Carrier LLC' }, cfg(), null).outcome, 'carrier_cancellation_required');
    assert.equal(assessCarrierState(clear, cfg(), 'Carrier Assigned').outcome, 'carrier_cancellation_required');
  });
  test('pure: conflicting sources never complete (treated as assigned)', () => {
    const r = assessCarrierState({ ...clear, b: 'true' }, cfg(), null);
    assert.equal(r.outcome, 'carrier_cancellation_required');
    assert.match(r.detail, /Conflicting/);
  });
  test('pure: unknown values or stages are unknown', () => {
    assert.equal(assessCarrierState({ ...clear, e: 'something' }, cfg(), null).outcome, 'carrier_state_unknown');
    assert.equal(assessCarrierState({ ...clear, b: '' }, cfg(), null).outcome, 'carrier_state_unknown');
    assert.equal(assessCarrierState({ ...clear, hs_pipeline_stage: 'other_stage' }, cfg(), null).outcome, 'carrier_state_unknown');
  });
  test('pure: stage configuration alone is sufficient (no carrier property required)', () => {
    const stageOnly = cfg({ carrierAssignmentFields: [] });
    assert.equal(assessCarrierState({ hs_pipeline_stage: 'pre' }, stageOnly, null).outcome, 'carrier_not_assigned');
    assert.equal(assessCarrierState({ hs_pipeline_stage: 'assigned' }, stageOnly, null).outcome, 'carrier_cancellation_required');
  });
  test('pure: fields alone are sufficient; nothing configured or bad config is unknown', () => {
    const fieldsOnly = cfg({ preAssignmentStageIds: [], carrierAssignedStageIds: [] });
    assert.equal(assessCarrierState(clear, fieldsOnly, null).outcome, 'carrier_not_assigned');
    const none = cfg({ preAssignmentStageIds: [], carrierAssignedStageIds: [], carrierAssignmentFields: [] });
    assert.equal(assessCarrierState(clear, none, null).outcome, 'carrier_state_unknown');
    assert.equal(assessCarrierState(clear, cfg({ carrierAssignmentFieldsError: 'bad' }), null).outcome, 'carrier_state_unknown');
  });

  test('assigned/dispatched stage via HTTP: hold released, carrier task, not moved', async () => {
    seedQuote(); seedTicket({ hs_pipeline_stage: STAGE.assignedDispatched }); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.body.carrierResult, 'carrier_cancellation_required');
    assert.equal(res.body.paymentResult, 'hold_released');
    assert.equal(res.body.nextAction, 'staff_task');
    notMoved(res);
  });

  test('malformed HUBSPOT_CARRIER_ASSIGNMENT_FIELDS fails closed', async () => {
    process.env.HUBSPOT_CARRIER_ASSIGNMENT_FIELDS = '[{"property":"x","type":"enumeration","assigned":["a"]}]';
    seedQuote(); seedTicket(); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.body.carrierResult, 'carrier_state_unknown');
    notMoved(res);
  });

  test('ticket already moved to Customer Canceled outside this system: not treated as completed', async () => {
    seedQuote(); seedTicket({ hs_pipeline_stage: STAGE.customerCanceled }); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_released', 'the hold is still released');
    assert.equal(res.body.carrierResult, 'carrier_state_unknown');
    assert.equal(res.body.result, 'action_required');
  });
});

describe('cancellation: request validation and contract', () => {
  test('missing or wrong secret: 401, nothing read or changed', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    assert.equal((await requestCancellation(undefined, null)).status, 401);
    assert.equal((await requestCancellation(undefined, 'wrong')).status, 401);
    assert.equal((await requestCancellation(undefined, process.env.HUBSPOT_CAPTURE_WEBHOOK_SECRET)).status, 401);
    assert.equal(hubspot.length, 0);
    assert.equal(stripeCalls.length, 0);
    assert.equal(db.booking_cancellations.length, 0);
  });

  test('ticket belongs to another reference: 200 staff_task, nothing changed', async () => {
    seedQuote(); seedTicket({ quote_number: 'RA-100999' }); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.status, 200);
    assert.equal(res.body.result, 'ticket_reference_mismatch');
    assert.equal(res.body.nextAction, 'staff_task');
    assert.equal(stripeCalls.length, 0);
    assert.equal(db.booking_cancellations.length, 0);
    assert.equal(writes.length, 0);
  });

  test('ticket not set to Cancel: 200 none; after a recorded cancellation: staff_task', async () => {
    seedQuote(); seedTicket({ cancellation_request: 'Not Requested' }); seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.status, 200);
    assert.equal(res.body.result, 'cancellation_not_requested');
    assert.equal(res.body.nextAction, 'none');
    assert.equal(stripeCalls.length, 0);
    db.booking_cancellations.push({ reference_id: REF, request_count: 1 });
    const after = await requestCancellation();
    assert.equal(after.body.nextAction, 'staff_task');
    assert.match(after.body.message, /already recorded as canceled/);
  });

  test('malformed: 400; HubSpot unreadable: 502; unknown reference: 200 staff_task', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    assert.equal((await requestCancellation({ quote_number: 'nope', ticket_id: TICKET })).status, 400);
    assert.equal((await requestCancellation({ quote_number: REF, ticket_id: 'abc' })).status, 400);
    sw.hubspotReadDown = true;
    const down = await requestCancellation();
    assert.equal(down.status, 502);
    assert.equal(down.body.result, 'hubspot_unavailable');
    sw.hubspotReadDown = false;
    db.quotes.length = 0;
    const unknown = await requestCancellation();
    assert.equal(unknown.status, 200);
    assert.equal(unknown.body.result, 'reference_not_found');
    assert.equal(unknown.body.nextAction, 'staff_task');
    assert.equal(stripeCalls.length, 0);
  });

  test('ticket id omitted: resolved by Quote Number', async () => {
    seedQuote(); seedTicket(); seedAuthorization();
    const res = await requestCancellation({ quote_number: REF });
    assert.equal(res.body.ticketId, TICKET);
    assert.equal(res.body.result, 'cancellation_completed');
  });
});

// RA-01 Phase 2B: Stripe's explicit 'expired' cancellation reason (synthetic data only).
describe('cancellation: Stripe "expired" reason (Phase 2B)', () => {
  test('employee-initiated cancellation still releases the hold and records a cancellation, not an expiry', async () => {
    seedQuote(); seedTicket(); const a = seedAuthorization();
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_released');
    assert.equal(row(a.id).status, 'canceled');
    assert.equal(row(a.id).status_reason, 'Hold released: booking canceled (HubSpot Cancellation Request).');
    assert.equal(pis.get('pi_1').cancellation_reason, 'requested_by_customer');
    assert.deepEqual(stripeActions(), [['cancel', 'pi_1', `cancel_${a.id}`]]);
  });

  test('hold that expired with reason "expired" (webhook missed): verified as expired, nothing released', async () => {
    seedQuote(); seedTicket();
    const a = seedAuthorization({ status: 'authorized', piStatus: 'canceled' });
    pis.get('pi_1').cancellation_reason = 'expired';
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_expired', 'previously reported as already_released');
    assert.equal(res.body.result, 'cancellation_completed');
    assert.equal(row(a.id).status, 'expired', 'previously recorded as canceled');
    assert.match(row(a.id).status_reason, /\(expired\)/, "Stripe's reason quoted");
    assert.equal(stripeActions().length, 0, 'no release attempted');
  });

  test('historical row recorded as canceled with reason "expired": reported as an expiry, row left unchanged', async () => {
    seedQuote(); seedTicket({ customer_card_hold_status: 'Not Authorized' });
    const a = seedAuthorization({ status: 'canceled', piStatus: 'canceled', extra: { status_reason: 'expired' } });
    pis.get('pi_1').cancellation_reason = 'expired';
    const before = structuredClone(row(a.id));
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_expired');
    assert.equal(res.body.result, 'cancellation_completed');
    assert.deepEqual(row(a.id), before, 'historical record not modified');
    assert.equal(stripeActions().length, 0);
  });

  test('existing "automatic" expiry is still reported as hold_expired', async () => {
    seedQuote(); seedTicket();
    const a = seedAuthorization({ status: 'authorized', piStatus: 'canceled' });
    pis.get('pi_1').cancellation_reason = 'automatic';
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_expired');
    assert.equal(row(a.id).status, 'expired');
  });

  test('declined checkout still open at cancellation: the payable session is closed, not left behind', async () => {
    // A decline returns the PaymentIntent to requires_payment_method and leaves the session open.
    seedQuote(); seedTicket({ customer_card_hold_status: 'Not Authorized' });
    db.booking_details[0].status = 'ready_for_payment';
    pis.set('pi_d', { id: 'pi_d', status: 'requires_payment_method', amount: 185000, metadata: { reference_id: REF }, last_payment_error: { code: 'card_declined', message: 'Your card was declined.' } });
    const a = seedAuthorization({ pi: null, status: 'pending', authorizedAt: null, extra: { stripe_payment_intent_id: 'pi_d' } });
    sessions.set(a.stripe_checkout_session_id, { id: a.stripe_checkout_session_id, status: 'open', payment_intent: 'pi_d' });
    assert.equal((await deliverWebhook('payment_intent.payment_failed', { ...pis.get('pi_d') })).status, 200);
    assert.equal(row(a.id).status, 'pending', 'decline does not end tracking (previously "failed", which this flow skipped)');

    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'checkout_closed');
    assert.equal(res.body.result, 'cancellation_completed');
    assert.equal(sessions.get(a.stripe_checkout_session_id).status, 'expired', 'no payable session remains');
    assert.equal(row(a.id).status, 'failed');
  });

  test('amount_mismatch hold (with its PaymentIntent recorded): cancellation releases it once', async () => {
    seedQuote(); seedTicket({ customer_card_hold_status: 'Not Authorized' });
    db.booking_details[0].status = 'ready_for_payment';
    const a = seedAuthorization({ pi: 'pi_m', status: 'amount_mismatch', authorizedAt: null, amountCents: 5181, extra: { status_reason: 'PaymentIntent amount 5181 does not match currently expected 6000' } });
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'hold_released');
    assert.equal(res.body.result, 'cancellation_completed');
    assert.equal(row(a.id).status, 'canceled');
    assert.equal(pis.get('pi_m').status, 'canceled');
    assert.equal(pis.get('pi_m').cancellation_reason, 'requested_by_customer');
    assert.deepEqual(stripeActions(), [['cancel', 'pi_m', `cancel_${a.id}`]]);
    // Stripe's resulting event changes nothing further.
    assert.equal((await deliverWebhook('payment_intent.canceled', pis.get('pi_m'))).status, 200);
    assert.equal(row(a.id).status, 'canceled');
    const again = await requestCancellation();
    assert.equal(again.body.paymentResult, 'hold_released', 'stored result reused');
    assert.equal(stripeActions().length, 1, 'never released twice');
  });

  test('a hold released earlier by request is still "already released", not an expiry', async () => {
    seedQuote(); seedTicket();
    const a = seedAuthorization({ status: 'authorized', piStatus: 'canceled' });
    pis.get('pi_1').cancellation_reason = 'requested_by_customer';
    const res = await requestCancellation();
    assert.equal(res.body.paymentResult, 'already_released');
    assert.equal(row(a.id).status, 'canceled');
  });
});
