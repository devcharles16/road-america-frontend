// RA-01 Phase 2D: internal payment-authorization alerts (payments/authorizationAlerts.js), with the
// REAL reconciler (payments/authorizationReconciler.js) and webhook handlers where relevant,
// against an in-memory database (counts writes, can fail chosen queries), a simulated Stripe, a
// simulated HubSpot and a recording email sender. All data is synthetic; nothing is sent.
import { test, describe, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeRpc, cancellationHubspotStubs } from './helpers/cancellationFakes.js';

// ---------- in-memory database ----------
const db = { quotes: [], shipments: [], booking_selections: [], booking_details: [], payment_authorizations: [], booking_cancellations: [] };
let nextId = 1;
const writes = [];
let failSelect = null; // (table, eqs) => true to fail this select
let hideFromAuthorizedQuery = new Set(); // row ids left out of the "status = authorized" query only
// Real column lists, from the repository SQL. A query naming any other column (in select, a filter
// or the order) fails the way PostgREST does, e.g. "column booking_cancellations.id does not exist".
//   payment_authorizations: payment_authorizations_setup.sql + _capture.sql + _capture_before.sql
//   booking_cancellations:  booking_cancellations_setup.sql (primary key reference_id; no id column)
const SCHEMA = {
  payment_authorizations: ['id', 'reference_id', 'package', 'stripe_checkout_session_id', 'stripe_payment_intent_id', 'amount_cents', 'currency',
    'livemode', 'status', 'status_reason', 'authorized_at', 'canceled_at', 'expires_at_estimate', 'created_at', 'updated_at',
    'captured_amount_cents', 'captured_at', 'capture_before'],
  booking_cancellations: ['reference_id', 'hubspot_ticket_id', 'requested_at', 'last_requested_at', 'request_count', 'payment_outcome', 'payment_detail',
    'payment_authorization_id', 'payment_resolved_at', 'listing_outcome', 'cancellation_status', 'completed_at', 'hubspot_synced_at', 'last_error',
    'created_at', 'updated_at'],
};
function unknownColumn(table, st) {
  const known = SCHEMA[table];
  if (!known) return null;
  const used = [...(st.columns || []), ...st.filterColumns, ...(st.order ? [st.order[0]] : [])];
  const bad = used.find((c) => c !== '*' && !known.includes(c));
  return bad ? { code: '42703', message: `column ${table}.${bad} does not exist` } : null;
}
function from(table) {
  const st = { op: null, filters: [], filterColumns: [], columns: null, eqs: {}, payload: null, returning: false, single: false, order: null, range: null };
  const exec = async () => {
    const schemaError = unknownColumn(table, st);
    if (schemaError) return { data: null, error: schemaError };
    if (st.op === 'select' && failSelect?.(table, st.eqs)) return { data: null, error: { message: `simulated ${table} read failure` } };
    const rows = db[table];
    let matched = rows.filter((r) => st.filters.every((f) => f(r)));
    if (st.op === 'select' && table === 'payment_authorizations' && st.eqs.status === 'authorized') matched = matched.filter((r) => !hideFromAuthorizedQuery.has(r.id));
    if (st.op === 'insert') { writes.push([table, 'insert']); rows.push({ id: nextId++, ...st.payload }); return { data: null, error: null }; }
    if (st.op === 'update') {
      writes.push([table, 'update']);
      matched.forEach((r) => Object.assign(r, st.payload));
      const out = matched.map((r) => ({ ...r }));
      return { data: st.returning ? (st.single ? out[0] ?? null : out) : null, error: null };
    }
    let sorted = matched;
    if (st.order) { const [c, asc] = st.order; sorted = [...matched].sort((x, y) => (x[c] < y[c] ? -1 : x[c] > y[c] ? 1 : 0) * (asc ? 1 : -1)); }
    if (st.range) sorted = sorted.slice(st.range[0], st.range[1] + 1);
    const out = sorted.map((r) => ({ ...r }));
    return { data: st.single ? out[0] ?? null : out, error: null };
  };
  const b = {
    select(cols) {
      if (st.op === null) { st.op = 'select'; st.columns = String(cols ?? '*').split(',').map((c) => c.trim()).filter(Boolean); } else st.returning = true;
      return b;
    },
    update(p) { st.op = 'update'; st.payload = p; return b; },
    insert(p) { st.op = 'insert'; st.payload = p; return b; },
    eq(c, v) { st.filterColumns.push(c); st.eqs[c] = v; st.filters.push((r) => r[c] === v); return b; },
    in(c, a) { st.filterColumns.push(c); st.filters.push((r) => a.includes(r[c])); return b; },
    gte(c, v) { st.filterColumns.push(c); st.filters.push((r) => r[c] != null && r[c] >= v); return b; },
    order(c, o) { st.order = [c, o?.ascending !== false]; return b; }, limit() { return b; },
    range(a, z) { st.range = [a, z]; return b; },
    maybeSingle() { st.single = true; return b; }, single() { st.single = true; return b; },
    then(res, rej) { return exec().then(res, rej); },
  };
  return b;
}
const rpc = makeRpc(db);

// ---------- simulated Stripe ----------
const pis = new Map();
const sessions = new Map();
const charges = new Map();
const stripeCalls = [];
let stripeDown = false;
let stripeEnv = 'live';
const violations = [];
const violation = (name) => async () => { violations.push(name); return {}; };
const fakeStripe = {
  paymentIntents: {
    async retrieve(id, params) {
      stripeCalls.push(['pi', id]);
      if (stripeDown) throw Object.assign(new Error('Stripe unreachable'), { type: 'StripeConnectionError' });
      const pi = pis.get(id);
      if (!pi) throw Object.assign(new Error(`No such payment_intent: '${id}'`), { type: 'StripeInvalidRequestError' });
      const copy = structuredClone(pi);
      if (params?.expand?.includes('latest_charge') && copy.latest_charge) copy.latest_charge = structuredClone(charges.get(copy.latest_charge) || null);
      return copy;
    },
    cancel: violation('pi.cancel'), capture: violation('pi.capture'), create: violation('pi.create'), update: violation('pi.update'), confirm: violation('pi.confirm'),
  },
  checkout: { sessions: {
    async retrieve(id) {
      stripeCalls.push(['session', id]);
      if (stripeDown) throw Object.assign(new Error('Stripe unreachable'), { type: 'StripeConnectionError' });
      const s = sessions.get(id);
      if (!s) throw Object.assign(new Error(`No such checkout.session: '${id}'`), { type: 'StripeInvalidRequestError' });
      return structuredClone(s);
    },
    create: violation('session.create'), expire: violation('session.expire'),
  } },
};

// ---------- simulated HubSpot ----------
const tickets = [];
const hubspotWrites = [];
let hubspotDown = false;
async function getCardHoldStatusesForQuoteNumbers(refs) {
  if (hubspotDown) throw new Error('HubSpot ticket search failed (HTTP 503)');
  return new Map(refs.map((r) => [r, tickets.filter((t) => t.quote_number === r).map((t) => ({ ticketId: t.id, cardHoldStatus: t.status }))]));
}
const noop = async () => null;
mock.module('../supabaseClient.js', { exports: { default: { from, rpc } } });
const realStripeClient = await import('../utils/stripeClient.js?real-for-tests');
mock.module('../utils/stripeClient.js', { exports: { getStripeClient: () => fakeStripe, getStripeEnvironment: () => stripeEnv, isAmbiguousStripeError: realStripeClient.isAmbiguousStripeError, validateStripeKeyEnvironment: realStripeClient.validateStripeKeyEnvironment } });
mock.module('../utils/hubspotTickets.js', {
  exports: {
    getCardHoldStatusesForQuoteNumbers, normalizeQuoteNumberForSearch: (v) => String(v ?? '').trim().toLowerCase(),
    writeCardHoldStatusToTicket: async (...a) => { hubspotWrites.push(a); return true; },
    syncCardHoldStatusToHubspot: async (...a) => { hubspotWrites.push(a); },
    finalizeCaptureOutcome: noop, resolveTicketId: noop, getLatestTrackingStatusFromHubspot: noop, syncBookingDetailsToHubspot: noop,
    syncSelectedPackageToHubspot: noop, selectLatestPropertyHistoryEntry: () => null, formatPoc: () => '', toHubspotDateMillis: () => null,
    ...cancellationHubspotStubs(noop),
  },
});

const { createAuthorizationAlerts, parseAlertsSetting, isExpiredAuthorizationRow, isDigestTime, formatEastern } = await import('../payments/authorizationAlerts.js');
const { createAuthorizationReconciler } = await import('../payments/authorizationReconciler.js');
const { handleCheckoutSessionCompleted } = await import('../routes/stripeWebhookRouter.js');
const { setUntrackedHoldListener } = await import('../payments/untrackedHoldReports.js');

// ---------- helpers ----------
const H = 60 * 60 * 1000;
// Fixed clock. 2027-01-09 is a Saturday; 2027-01-11 a Monday. Eastern = UTC-5 in January.
const SAT_10AM_ET = Date.parse('2027-01-09T15:00:00Z');
const MON_8_59_ET = Date.parse('2027-01-11T13:59:00Z');
const MON_9AM_ET = Date.parse('2027-01-11T14:00:00Z');
const TUE_9AM_ET = Date.parse('2027-01-12T14:00:00Z');
let clock = SAT_10AM_ET;
const emails = [];
let emailMode = 'ok'; // 'ok' | 'fail' | 'throw' | 'hang' | 'replay' | 'unconfirmed'
let failFor = null; // recipient whose deliveries fail
let failForError = null; // the error those deliveries return
let resendError = null; // { name, message } returned as utils/email.js returns a Resend error
let resendThrow = null; // { name, message } thrown
const attempts = [];
// Shaped like utils/email.js: { success: true, data } on success, { success: false, error } on a
// Resend error.
async function sendEmail(msg) {
  attempts.push(msg);
  if (failFor && msg.to.includes(failFor)) return { success: false, error: failForError || { message: 'rejected' } };
  if (resendError) return { success: false, error: { ...resendError } };
  if (resendThrow) throw Object.assign(new Error(resendThrow.message), { name: resendThrow.name });
  if (emailMode === 'hang') return new Promise(() => {});
  // Resend's successful replay of an earlier send with the same idempotency key: the original id.
  if (emailMode === 'replay') return { success: true, data: { id: 'email_original' } };
  if (emailMode === 'unconfirmed') return undefined;
  if (emailMode === 'throw') throw new Error('Resend unreachable');
  if (emailMode === 'fail') return { success: false, error: { message: 'rejected' } };
  emails.push(msg);
  return { success: true, data: { id: `email_${attempts.length}` } };
}
const logs = [];
const logger = { log: (m) => logs.push(m), error: (m) => logs.push(m), warn: (m) => logs.push(m) };
const ENV = { AUTHORIZATION_ALERTS: 'on', AUTHORIZATION_RECONCILIATION_MODE: 'observe', ADMIN_ALERT_EMAIL: 'staff@example.test', SECURITY_ALERT_TO: 'owner@example.test' };
const alerts = (env = ENV) => createAuthorizationAlerts({ env, now: () => clock, log: logger, sendEmail });
const iso = (ms) => new Date(ms).toISOString();
const summary = (extra = {}) => ({ mode: 'observe', expectedLive: true, issues: [], rowRefs: new Map(), evaluatedRowIds: new Set(), okTicketRefs: new Set(), ambiguityComplete: true, ambiguousKeys: new Set(), hubspotReadOk: true, runFailed: false, wouldCorrect: 0, ...extra });
const toStaff = () => emails.filter((e) => e.to.includes('staff@example.test') && !e.subject.includes('digest'));
const toOwner = () => emails.filter((e) => e.to.includes('owner@example.test'));
const digests = () => emails.filter((e) => e.subject.includes('digest'));
function row(ref, fields) {
  const r = { id: nextId++, reference_id: ref, livemode: true, status: 'authorized', status_reason: null, stripe_payment_intent_id: null, stripe_checkout_session_id: null, authorized_at: iso(clock - 2 * H), capture_before: null, expires_at_estimate: null, canceled_at: null, created_at: iso(clock - 3 * H), updated_at: iso(clock - 3 * H), ...fields };
  db.payment_authorizations.push(r);
  return r;
}

beforeEach(() => {
  for (const t of Object.keys(db)) db[t].length = 0;
  pis.clear(); sessions.clear(); charges.clear(); stripeCalls.length = 0; violations.length = 0; writes.length = 0;
  tickets.length = 0; hubspotWrites.length = 0; emails.length = 0; logs.length = 0;
  stripeDown = false; hubspotDown = false; failSelect = null; emailMode = 'ok'; clock = SAT_10AM_ET;
  stripeEnv = 'live'; failFor = null; failForError = null; resendError = null; resendThrow = null; attempts.length = 0; hideFromAuthorizedQuery = new Set();
  setUntrackedHoldListener(null);
});

// ---------- settings and helpers ----------
describe('alert settings', () => {
  test('AUTHORIZATION_ALERTS: off by default; invalid values are off', () => {
    assert.deepEqual(parseAlertsSetting(undefined), { setting: 'off', invalid: false });
    assert.deepEqual(parseAlertsSetting(' ON '), { setting: 'on', invalid: false });
    for (const v of ['true', '1', 'yes', 'enabled']) assert.deepEqual(parseAlertsSetting(v), { setting: 'off', invalid: true });
  });

  test('off, invalid, or reconciliation off: nothing is read or sent', async () => {
    row('RA-700001', { capture_before: iso(clock + 10 * H) });
    for (const env of [{ ...ENV, AUTHORIZATION_ALERTS: undefined }, { ...ENV, AUTHORIZATION_ALERTS: 'maybe' }, { ...ENV, AUTHORIZATION_RECONCILIATION_MODE: 'off' }, { ...ENV, AUTHORIZATION_RECONCILIATION_MODE: undefined }]) {
      await alerts(env).processRun(summary());
    }
    assert.equal(emails.length, 0);
    assert.equal(stripeCalls.length, 0);
  });

  test('digest time is Monday-Friday from 9:00 a.m. Eastern', () => {
    assert.equal(isDigestTime(SAT_10AM_ET), false);
    assert.equal(isDigestTime(MON_8_59_ET), false);
    assert.equal(isDigestTime(MON_9AM_ET), true);
    assert.match(formatEastern(MON_9AM_ET), /Jan 11, 2027.*9:00.*EST/);
  });

  test('historical expiry classification', () => {
    assert.equal(isExpiredAuthorizationRow({ status: 'expired' }), true);
    assert.equal(isExpiredAuthorizationRow({ status: 'canceled', status_reason: 'expired' }), true, 'pre-Phase-2B webhook row');
    assert.equal(isExpiredAuthorizationRow({ status: 'canceled', status_reason: 'automatic' }), true);
    assert.equal(isExpiredAuthorizationRow({ status: 'canceled', status_reason: 'Verified in Stripe during cancellation: canceled (expired).' }), true, 'pre-Phase-2B cancellation-flow row');
    assert.equal(isExpiredAuthorizationRow({ status: 'canceled', status_reason: 'requested_by_customer' }), false, 'a release');
    assert.equal(isExpiredAuthorizationRow({ status: 'canceled', status_reason: 'Hold released: booking canceled (HubSpot Cancellation Request).' }), false, 'a shipment cancellation');
    assert.equal(isExpiredAuthorizationRow({ status: 'failed', status_reason: 'Checkout session expired without completing payment' }), false, 'a Checkout Session expiry');
  });
});

// ---------- deadlines ----------
describe('capture deadlines', () => {
  test('48h staff notice -> 24h urgent -> 12h owner escalation, each sent once, on a Saturday', async () => {
    const a = alerts();
    row('RA-700010', { capture_before: iso(clock + 47 * H), stripe_payment_intent_id: 'pi_d1' });
    await a.processRun(summary());
    assert.equal(toStaff().length, 1, 'staff notice on a weekend');
    assert.doesNotMatch(toStaff()[0].subject, /URGENT/);
    assert.equal(digests().length, 0, 'no routine digest on Saturday');
    await a.processRun(summary());
    assert.equal(toStaff().length, 1, 'not repeated');
    clock += 24 * H; // 23h left (Sunday)
    await a.processRun(summary());
    assert.equal(toStaff().length, 2);
    assert.match(toStaff()[1].subject, /URGENT/);
    assert.equal(toOwner().length, 0);
    clock += 12 * H; // 11h left
    await a.processRun(summary());
    assert.equal(toOwner().length, 1, 'owner escalation at 12 hours');
    assert.match(toOwner()[0].subject, /ESCALATION/);
    await a.processRun(summary());
    assert.equal(toOwner().length, 1, 'owner told once');
    assert.equal(writes.length, 0, 'alerts never write');
  });

  test('without a confirmed carrier assignment: never "capture", review renewal instead', async () => {
    row('RA-700011', { capture_before: iso(clock + 20 * H) });
    db.quotes.push({ reference_id: 'RA-700011', website_tracking_status: 'Quoted' });
    await alerts().processRun(summary());
    const html = toStaff()[0].html;
    assert.match(html, /No confirmed carrier assignment is on file\. Do not capture\. Review the booking&#39;s renewal requirements/);
    assert.doesNotMatch(html, /Capture may proceed/);
  });

  test('with a confirmed carrier assignment and a real future deadline: verify through the existing procedure, never "capture may proceed"', async () => {
    row('RA-700012', { capture_before: iso(clock + 20 * H) });
    db.quotes.push({ reference_id: 'RA-700012', website_tracking_status: 'Carrier Assigned' });
    await alerts().processRun(summary());
    const html = toStaff()[0].html;
    assert.match(html, /Website Tracking Status shows &quot;Carrier Assigned&quot;\. Before the deadline, verify in the Stripe Dashboard that the authorization is still valid and confirm the Confirmed Carrier Assignment through the existing capture procedure/);
    assert.doesNotMatch(html, /may proceed/i);
  });

  for (const [name, fields, expected] of [
    ['deadline already passed', { capture_before: iso(clock - 2 * H) }, /The deadline has passed\. Do not capture\./],
    ['deadline only estimated', { expires_at_estimate: iso(clock + 20 * H) }, /This deadline is an estimate.*Do not capture on this basis/],
  ]) {
    test(`${name}, even with Carrier Assigned: "do not capture", verify in Stripe`, async () => {
      row('RA-700017', fields);
      db.quotes.push({ reference_id: 'RA-700017', website_tracking_status: 'Carrier Assigned' });
      await alerts().processRun(summary());
      const html = emails.map((e) => e.html).join('\n');
      assert.match(html, expected);
      assert.doesNotMatch(html, /may proceed/i);
    });
  }

  test('carrier assignment could not be checked: "do not capture"', async () => {
    row('RA-700018', { capture_before: iso(clock + 20 * H) });
    failSelect = (table) => table === 'shipments';
    await alerts().processRun(summary());
    assert.match(toStaff()[0].html, /carrier assignment could not be checked\. Do not capture\./);
  });

  test('estimated deadline is labelled; more than 48h away: nothing', async () => {
    row('RA-700013', { expires_at_estimate: iso(clock + 30 * H) });
    row('RA-700014', { capture_before: iso(clock + 49 * H) });
    await alerts().processRun(summary());
    assert.equal(toStaff().length, 1);
    assert.match(toStaff()[0].html, /RA-700013[\s\S]*\(estimated\)/);
    assert.doesNotMatch(toStaff()[0].html, /RA-700014/);
  });

  test('resolved only on positive confirmation: a failed read never closes the issue', async () => {
    const a = alerts();
    const r = row('RA-700015', { capture_before: iso(clock + 30 * H) });
    await a.processRun(summary());
    assert.ok(a.open.has(`deadline:${r.id}`));
    failSelect = (table, eqs) => table === 'payment_authorizations' && eqs.status === 'authorized';
    await a.processRun(summary());
    assert.ok(a.open.has(`deadline:${r.id}`), 'still open after a failed read');
    failSelect = null;
    r.status = 'captured';
    await a.processRun(summary());
    assert.ok(!a.open.has(`deadline:${r.id}`), 'closed once the complete read shows it captured');
  });

  test('test-mode authorizations never alert', async () => {
    row('RA-700016', { capture_before: iso(clock + 5 * H), livemode: false });
    await alerts().processRun(summary());
    assert.equal(emails.length, 0);
  });
});

// ---------- renewals ----------
describe('expired authorizations needing renewal', () => {
  for (const [name, fields] of [
    ['expired', { status: 'expired', status_reason: 'expired' }],
    ['historical canceled with reason "expired"', { status: 'canceled', status_reason: 'expired' }],
    ['historical cancellation-flow quote', { status: 'canceled', status_reason: 'Verified in Stripe during cancellation: canceled (expired).' }],
  ]) {
    test(`${name}: staff notice (renewal review, never capture)`, async () => {
      row('RA-700020', { ...fields, stripe_payment_intent_id: 'pi_r1', canceled_at: iso(clock - 5 * H), updated_at: iso(clock - 5 * H) });
      await alerts().processRun(summary());
      assert.equal(toStaff().length, 1);
      assert.match(toStaff()[0].html, /Expired authorization: renewal review needed[\s\S]*RA-700020[\s\S]*Do not capture/);
    });
  }

  for (const [name, setup] of [
    ['a release by staff', () => row('RA-700021', { status: 'canceled', status_reason: 'requested_by_customer', updated_at: iso(clock - H) })],
    ['a shipment cancellation', () => { row('RA-700021', { status: 'expired', updated_at: iso(clock - H) }); db.booking_cancellations.push({ reference_id: 'RA-700021' }); }],
    ['a Checkout Session that expired unpaid', () => row('RA-700021', { status: 'failed', status_reason: 'Checkout session expired without completing payment', updated_at: iso(clock - H) })],
    ['a later attempt in progress', () => { row('RA-700021', { status: 'expired', updated_at: iso(clock - 5 * H) }); row('RA-700021', { status: 'pending', updated_at: iso(clock - H) }); }],
    ['an earlier capture', () => { row('RA-700021', { status: 'captured', updated_at: iso(clock - 9 * H) }); row('RA-700021', { status: 'expired', updated_at: iso(clock - H) }); }],
    ['test mode', () => row('RA-700021', { status: 'expired', livemode: false, updated_at: iso(clock - H) })],
  ]) {
    test(`not a renewal: ${name}`, async () => {
      setup();
      await alerts().processRun(summary());
      assert.equal(emails.length, 0);
    });
  }

  test('a renewal issue closes when a new attempt starts, and is never closed by the 30-day window alone', async () => {
    const a = alerts();
    const r = row('RA-700022', { status: 'expired', updated_at: iso(clock - 29 * 24 * H), canceled_at: iso(clock - 29 * 24 * H) });
    await a.processRun(summary());
    const key = `renewal:RA-700022:${r.id}`;
    assert.ok(a.open.has(key));
    clock += 3 * 24 * H; // now 32 days old
    await a.processRun(summary());
    assert.ok(a.open.has(key), 'still open: aging out of the window is not a resolution');
    row('RA-700022', { status: 'pending', updated_at: iso(clock) });
    await a.processRun(summary());
    assert.ok(!a.open.has(key), 'closed: a new attempt started');
  });
});

// ---------- reconciliation issues ----------
describe('issues from reconciliation', () => {
  test('mismatch, uncertainty and payment review: immediate; HubSpot ticket issues: digest only', async () => {
    const a = alerts();
    await a.processRun(summary({
      issues: [
        { key: 'row:11:mismatch', message: 'attempt #11 (RA-700030): unresolved amount mismatch.' },
        { key: 'row:12:uncertain', message: 'attempt #12 (RA-700031) is "capture_uncertain".' },
        { key: 'row:13:canceled-booking', message: 'attempt #13 (RA-700032): completed authorization for a canceled booking.' },
        { key: 'hubspot:RA-700033:none', message: 'no HubSpot ticket has Quote Number RA-700033.' },
      ],
      rowRefs: new Map([[11, 'RA-700030'], [12, 'RA-700031'], [13, 'RA-700032']]),
    }));
    assert.equal(toStaff().length, 3, 'one email per issue');
    for (const ref of ['RA-700030', 'RA-700031', 'RA-700032']) assert.equal(toStaff().filter((e) => e.subject.endsWith(ref)).length, 1, ref);
    assert.match(toStaff().find((e) => e.subject.endsWith('RA-700031')).subject, /URGENT: Capture or cancellation uncertainty/);
    assert.ok(!toStaff().some((e) => e.html.includes('RA-700033')), 'ticket issue waits for the digest');
  });

  test('persistent reconciliation failure: immediate only from the second consecutive run', async () => {
    const a = alerts();
    const failing = summary({ issues: [{ key: 'hubspot:unavailable', message: 'HubSpot could not be read.' }], hubspotReadOk: false });
    await a.processRun(failing);
    assert.equal(emails.length, 0);
    await a.processRun(failing);
    assert.equal(toStaff().length, 1);
    assert.match(toStaff()[0].html, /Reconciliation failure/);
    await a.processRun(summary({ hubspotReadOk: null })); // HubSpot not attempted: not a resolution
    assert.ok(a.open.has('hubspot:unavailable'));
    await a.processRun(summary({ hubspotReadOk: true }));
    assert.ok(!a.open.has('hubspot:unavailable'));
  });

  test('a row outside this run\'s batch (rotation) is never treated as resolved', async () => {
    const a = alerts();
    db.payment_authorizations.push({ id: 21, reference_id: 'RA-700040', status: 'amount_mismatch', livemode: true, updated_at: iso(clock - 3 * H) });
    await a.processRun(summary({ issues: [{ key: 'row:21:mismatch', message: 'mismatch' }], rowRefs: new Map([[21, 'RA-700040']]) }));
    await a.processRun(summary()); // not in this run's batch
    assert.ok(a.open.has('row:21:mismatch'), 'still open: the row is still a mismatch');
    db.payment_authorizations[0].status = 'expired';
    await a.processRun(summary());
    assert.ok(!a.open.has('row:21:mismatch'), 'closed once the row is read back resolved');
  });

  test('a Stripe outage during the next check never closes an identity issue', async () => {
    const a = alerts();
    await a.processRun(summary({ issues: [{ key: 'row:31:identity', message: 'identity problem' }], rowRefs: new Map([[31, 'RA-700041']]) }));
    await a.processRun(summary({ issues: [{ key: 'row:31:verify', message: 'could not be verified' }], evaluatedRowIds: new Set([31]) }));
    assert.ok(a.open.has('row:31:identity'), 'evaluated but with another problem: still open');
    await a.processRun(summary({ evaluatedRowIds: new Set([31]) }));
    assert.ok(!a.open.has('row:31:identity'), 'evaluated clean: closed');
  });

  test('missing ticket: closed only when HubSpot returns exactly one ticket; HubSpot outage keeps it open', async () => {
    const a = alerts();
    await a.processRun(summary({ issues: [{ key: 'hubspot:RA-700042:none', message: 'no ticket' }] }));
    hubspotDown = true;
    await a.processRun(summary());
    assert.ok(a.open.has('hubspot:RA-700042:none'));
    hubspotDown = false;
    await a.processRun(summary());
    assert.ok(a.open.has('hubspot:RA-700042:none'), 'still no ticket');
    tickets.push({ id: 'T1', quote_number: 'RA-700042', status: 'Authorized' });
    await a.processRun(summary());
    assert.ok(!a.open.has('hubspot:RA-700042:none'));
  });

  test('ambiguous reference: closed only by a completed ambiguity check that no longer finds it', async () => {
    const a = alerts();
    await a.processRun(summary({ issues: [{ key: 'hubspot:RA-700043:ambiguous', message: 'ambiguous' }], ambiguousKeys: new Set(['ra-700043']) }));
    await a.processRun(summary({ ambiguityComplete: false, ambiguousKeys: new Set() }));
    assert.ok(a.open.has('hubspot:RA-700043:ambiguous'));
    await a.processRun(summary({ ambiguityComplete: true, ambiguousKeys: new Set() }));
    assert.ok(!a.open.has('hubspot:RA-700043:ambiguous'));
  });
});

// ---------- de-duplication, escalation, digest ----------
describe('de-duplication, escalation and the digest', () => {
  test('issues are de-duplicated independently: a new issue does not re-send others', async () => {
    const a = alerts();
    const mm = { key: 'row:41:mismatch', message: 'mismatch A' };
    await a.processRun(summary({ issues: [mm], rowRefs: new Map([[41, 'RA-700050']]) }));
    db.payment_authorizations.push({ id: 41, reference_id: 'RA-700050', status: 'amount_mismatch', livemode: true });
    await a.processRun(summary({ issues: [mm, { key: 'row:42:uncertain', message: 'uncertain B' }], rowRefs: new Map([[41, 'RA-700050'], [42, 'RA-700051']]) }));
    assert.equal(toStaff().length, 2);
    assert.match(toStaff()[1].html, /RA-700051/);
    assert.doesNotMatch(toStaff()[1].html, /RA-700050/, 'A not re-sent');
  });

  test('unresolved for 48 hours: owner escalation (also for digest-only categories)', async () => {
    const a = alerts();
    const s = summary({ issues: [{ key: 'hubspot:RA-700052:many', message: '2 tickets' }] });
    tickets.push({ id: 'T1', quote_number: 'RA-700052' }, { id: 'T2', quote_number: 'RA-700052' });
    await a.processRun(s);
    assert.equal(toOwner().length, 0);
    clock += 47 * H;
    await a.processRun(s);
    assert.equal(toOwner().length, 0);
    clock += 2 * H;
    await a.processRun(s);
    assert.equal(toOwner().length, 1);
    assert.match(toOwner()[0].html, /RA-700052[\s\S]*Unresolved for more than 48 hours/);
  });

  test('digest: weekdays only, first run at or after 9 a.m. Eastern, once per day; lists open and resolved items', async () => {
    const a = alerts();
    db.payment_authorizations.push({ id: 51, reference_id: 'RA-700060', status: 'amount_mismatch', livemode: true });
    await a.processRun(summary({ issues: [{ key: 'hubspot:RA-700061:none', message: 'no ticket' }, { key: 'row:51:mismatch', message: 'mm' }], rowRefs: new Map([[51, 'RA-700060']]) }));
    clock = MON_8_59_ET;
    await a.processRun(summary());
    assert.equal(digests().length, 0, 'not before 9');
    db.payment_authorizations[0].status = 'expired'; // the mismatch resolves
    clock = MON_9AM_ET;
    await a.processRun(summary({ mode: 'observe', wouldCorrect: 3 }));
    assert.equal(digests().length, 1);
    const d = digests()[0].html;
    assert.match(d, /RA-700061/, 'open item listed');
    assert.match(d, /Resolved since the last digest:[\s\S]*RA-700060/);
    assert.match(d, /observe mode: 3 correction/);
    await a.processRun(summary());
    assert.equal(digests().length, 1, 'once per day');
    clock = TUE_9AM_ET;
    await a.processRun(summary());
    assert.equal(digests().length, 2);
    assert.doesNotMatch(digests()[1].html, /Resolved since/, 'resolved items listed once');
  });

  test('every email is HTML-escaped and contains no customer details', async () => {
    db.quotes.push({ reference_id: 'RA-700070', customer_email: 'private@example.com', first_name: 'Private' });
    row('RA-700070', { capture_before: iso(clock + 10 * H) });
    await alerts().processRun(summary({ issues: [{ key: 'row:61:payment', message: '<script>alert(1)</script>' }], rowRefs: new Map([[61, 'RA-700070']]) }));
    const all = emails.map((e) => e.html).join('\n');
    assert.ok(!all.includes('<script>'));
    assert.match(all, /&lt;script&gt;/);
    assert.ok(!all.includes('private@example.com') && !all.includes('Private'));
  });

  test('idempotency keys: identical content reuses its key; an escalation gets a new key', async () => {
    const a = alerts();
    row('RA-700071', { capture_before: iso(clock + 40 * H) });
    await a.processRun(summary());
    const first = emails[0].idempotencyKey;
    const b = alerts(); // a restarted process
    await b.processRun(summary());
    assert.equal(emails[1].idempotencyKey, first, 'Resend refuses the repeat within 24 hours');
    clock += 20 * H;
    await b.processRun(summary());
    assert.notEqual(emails[2].idempotencyKey, first);
  });
});

// ---------- failures never interrupt anything ----------
describe('failure isolation', () => {
  test('email rejected or throwing: the issue stays unsent and is retried next run', async () => {
    const a = alerts();
    row('RA-700080', { capture_before: iso(clock + 10 * H) });
    emailMode = 'fail';
    await a.processRun(summary());
    emailMode = 'throw';
    await a.processRun(summary());
    assert.equal(emails.length, 0);
    emailMode = 'ok';
    await a.processRun(summary());
    assert.equal(toStaff().length, 1, 'delivered once email works');
  });

  test('no recipient configured: not sent, logged, retried later', async () => {
    const a = alerts({ ...ENV, ADMIN_ALERT_EMAIL: '' });
    row('RA-700081', { capture_before: iso(clock + 30 * H) });
    await a.processRun(summary());
    assert.equal(emails.length, 0);
    assert.ok(logs.some((m) => m.includes('no recipient configured')));
  });

  test('a failing detector leaves its issues as they were and the others still run', async () => {
    const a = alerts();
    row('RA-700082', { capture_before: iso(clock + 30 * H) });
    failSelect = (table) => table === 'booking_cancellations';
    await a.processRun(summary());
    assert.equal(toStaff().length, 1, 'deadline still alerted');
    assert.ok(logs.some((m) => m.includes('renewals check failed')));
  });

  test('the reconciler completes even if alert processing throws', async () => {
    const rec = createAuthorizationReconciler({ env: { AUTHORIZATION_RECONCILIATION_MODE: 'observe' }, log: logger, onRunComplete: async () => { throw new Error('alerts broke'); } });
    const s = await rec.runOnce();
    assert.equal(s.mode, 'observe');
    assert.ok(logs.some((m) => m.includes('after-run processing failed: alerts broke')));
  });
});

// ---------- untracked holds ----------
describe('untracked Stripe holds', () => {
  test('reported by the webhook: immediate alert, verified each run, closed only when Stripe confirms it ended', async () => {
    clock = Date.now();
    const a = alerts();
    a.register();
    db.quotes.push({ reference_id: 'RA-700090', gold_total_price: 1850, silver_paid_to_ra: 51.81 });
    db.booking_selections.push({ reference_id: 'RA-700090', package: 'gold' });
    db.payment_authorizations.push({ id: 71, reference_id: 'RA-700090', status: 'failed', livemode: true, stripe_checkout_session_id: 'cs_u', created_at: iso(clock - 30 * 24 * H), updated_at: iso(clock - 30 * 24 * H) });
    pis.set('pi_u', { id: 'pi_u', status: 'requires_capture', amount: 185000, livemode: true, metadata: { reference_id: 'RA-700090' } });
    const outcome = await handleCheckoutSessionCompleted({ id: 'cs_u', client_reference_id: 'RA-700090', payment_intent: 'pi_u' });
    assert.equal(outcome, 'untracked_hold');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(toStaff().length, 1, 'immediate');
    assert.match(toStaff()[0].html, /Untracked Stripe hold[\s\S]*RA-700090[\s\S]*pi_u/);
    await handleCheckoutSessionCompleted({ id: 'cs_u', client_reference_id: 'RA-700090', payment_intent: 'pi_u' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(toStaff().length, 1, 'duplicate report not re-sent');
    writes.length = 0; // the webhook's own guarded update attempts; the alert runs below must add none
    stripeDown = true;
    await a.processRun(summary());
    assert.ok(a.open.has('untracked:cs_u'), 'Stripe outage: still open');
    stripeDown = false;
    await a.processRun(summary());
    assert.ok(a.open.has('untracked:cs_u'), 'still live and untracked');
    pis.get('pi_u').status = 'canceled';
    await a.processRun(summary());
    assert.ok(!a.open.has('untracked:cs_u'), 'closed: Stripe shows it ended');
    assert.deepEqual(violations, []);
    assert.equal(writes.length, 0);
  });

  test('found by the alert check itself: a recent failed attempt whose session completed with a live hold', async () => {
    db.payment_authorizations.push({ id: 72, reference_id: 'RA-700091', status: 'failed', livemode: true, stripe_checkout_session_id: 'cs_f', created_at: iso(clock - 2 * 24 * H), updated_at: iso(clock - 2 * 24 * H) });
    sessions.set('cs_f', { id: 'cs_f', status: 'complete', payment_intent: 'pi_f', client_reference_id: 'RA-700091', livemode: true });
    pis.set('pi_f', { id: 'pi_f', status: 'requires_capture', livemode: true, metadata: { reference_id: 'RA-700091' } });
    await alerts().processRun(summary());
    assert.match(toStaff()[0].html, /Untracked Stripe hold[\s\S]*RA-700091/);
  });

  test('a report never throws into the webhook, even with alerts off', async () => {
    const a = alerts({ ...ENV, AUTHORIZATION_ALERTS: 'off' });
    a.register();
    db.payment_authorizations.push({ id: 73, reference_id: 'RA-700092', status: 'failed', livemode: true, stripe_checkout_session_id: 'cs_o' });
    db.quotes.push({ reference_id: 'RA-700092', gold_total_price: 1850 });
    db.booking_selections.push({ reference_id: 'RA-700092', package: 'gold' });
    pis.set('pi_o', { id: 'pi_o', status: 'requires_capture', amount: 185000, livemode: true, metadata: { reference_id: 'RA-700092' } });
    assert.equal(await handleCheckoutSessionCompleted({ id: 'cs_o', client_reference_id: 'RA-700092', payment_intent: 'pi_o' }), 'untracked_hold');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(emails.length, 0);
  });
});

// ---------- end to end with the real reconciler ----------
describe('with the real reconciler (observe mode)', () => {
  test('a mismatch found by reconciliation reaches staff in the same run; reconciliation stays read-only', async () => {
    clock = Date.now();
    const a = alerts();
    const rec = createAuthorizationReconciler({ env: { AUTHORIZATION_RECONCILIATION_MODE: 'observe' }, log: logger, now: () => clock, onRunComplete: a.processRun });
    db.payment_authorizations.push({ id: 81, reference_id: 'RA-700100', status: 'amount_mismatch', livemode: true, stripe_payment_intent_id: 'pi_mm', stripe_checkout_session_id: 'cs_mm', created_at: iso(clock - 3 * H), updated_at: iso(clock - 3 * H) });
    pis.set('pi_mm', { id: 'pi_mm', status: 'requires_capture', livemode: true, metadata: { reference_id: 'RA-700100' } });
    await rec.runOnce();
    assert.equal(toStaff().length, 1);
    assert.match(toStaff()[0].html, /Amount mismatch[\s\S]*RA-700100/);
    assert.equal(writes.length, 0, 'observe mode and alerts: no business-data writes');
    assert.equal(hubspotWrites.length, 0);
    assert.deepEqual(violations, []);
  });

  test('rotation: an issue whose row is not in the next batch stays open', async () => {
    clock = Date.now();
    const a = alerts();
    const rec = createAuthorizationReconciler({ env: { AUTHORIZATION_RECONCILIATION_MODE: 'observe' }, log: logger, now: () => clock, onRunComplete: a.processRun });
    for (let i = 0; i < 205; i++) {
      const ref = `RA-71${String(i).padStart(4, '0')}`;
      db.payment_authorizations.push({ id: 1000 + i, reference_id: ref, status: 'authorized', livemode: true, stripe_payment_intent_id: `pi_r${i}`, created_at: iso(clock - 3 * H), updated_at: iso(clock - 3 * H), authorized_at: iso(clock - 3 * H) });
      pis.set(`pi_r${i}`, { id: `pi_r${i}`, status: 'requires_capture', livemode: true, metadata: { reference_id: i === 0 ? 'RA-OTHER' : ref } });
    }
    for (let i = 0; i < 4; i++) { await rec.runOnce(); clock += H; }
    const key = 'row:1000:identity';
    assert.ok(a.open.has(key), 'identity issue stays open across rotated runs');
    assert.equal(toStaff().filter((e) => e.html.includes('RA-710000')).length, 1, 'alerted once');
  });
});

// ---------- Phase 2D review corrections ----------
describe('correction 2: production alerts require confirmed live mode', () => {
  test('a run that is not confirmed live (expectedLive false or missing) produces no staff or owner alerts', async () => {
    row('RA-700200', { capture_before: iso(clock + 5 * H), livemode: false });
    row('RA-700201', { capture_before: iso(clock + 5 * H) });
    for (const expectedLive of [false, undefined, null]) {
      await alerts().processRun(summary({ expectedLive, issues: [{ key: 'row:1:mismatch', message: 'mm' }], rowRefs: new Map([[1, 'RA-700200']]) }));
    }
    assert.equal(emails.length, 0);
    assert.equal(stripeCalls.length, 0);
  });

  test('a webhook report on a server not running against live Stripe produces no alert', async () => {
    stripeEnv = 'sandbox';
    const a = alerts();
    await a.onUntrackedHold({ sessionId: 'cs_t', referenceId: 'RA-700202', paymentIntentId: 'pi_t' });
    assert.equal(emails.length, 0);
    assert.equal(a.open.size, 0);
  });

  test('test-mode rows never produce deadline, renewal or untracked alerts on a live server', async () => {
    row('RA-700203', { capture_before: iso(clock + 5 * H), livemode: false });
    row('RA-700204', { status: 'expired', livemode: false, updated_at: iso(clock - H) });
    db.payment_authorizations.push({ id: 900, reference_id: 'RA-700205', status: 'failed', livemode: false, stripe_checkout_session_id: 'cs_tm', created_at: iso(clock - H) });
    sessions.set('cs_tm', { id: 'cs_tm', status: 'complete', payment_intent: 'pi_tm', client_reference_id: 'RA-700205', livemode: false });
    pis.set('pi_tm', { id: 'pi_tm', status: 'requires_capture', livemode: false, metadata: { reference_id: 'RA-700205' } });
    await alerts().processRun(summary());
    assert.equal(emails.length, 0);
  });
});

describe('correction 3: positive evidence for every resolution', () => {
  test('a deadline record missing from the query results stays open; deleted records too; only its own resolved row closes it', async () => {
    const a = alerts();
    const r = row('RA-700210', { capture_before: iso(clock + 30 * H) });
    await a.processRun(summary());
    const key = `deadline:${r.id}`;
    hideFromAuthorizedQuery.add(r.id); // reviewer's reproduction: absent from the new results
    await a.processRun(summary());
    assert.ok(a.open.has(key), 'absent from results: still open (its row is still authorized)');
    db.payment_authorizations.length = 0; // record gone entirely
    await a.processRun(summary());
    assert.ok(a.open.has(key), 'missing record: still open');
    db.payment_authorizations.push({ ...r, status: 'expired' });
    await a.processRun(summary());
    assert.ok(!a.open.has(key), 'closed once its own row reads back as expired');
  });

  test('renewal: missing rows keep it open; a later attempt (even one that expired too) closes it', async () => {
    const a = alerts();
    const r = row('RA-700211', { status: 'expired', updated_at: iso(clock - 2 * H), canceled_at: iso(clock - 2 * H) });
    await a.processRun(summary());
    const key = `renewal:RA-700211:${r.id}`;
    assert.ok(a.open.has(key));
    db.payment_authorizations.length = 0;
    await a.processRun(summary());
    assert.ok(a.open.has(key), 'no rows: not evidence of resolution');
    db.payment_authorizations.push(r);
    const later = row('RA-700211', { status: 'expired', updated_at: iso(clock - H), canceled_at: iso(clock - H) });
    await a.processRun(summary());
    assert.ok(!a.open.has(key), 'a later attempt exists: the earlier issue is closed');
    assert.ok(a.open.has(`renewal:RA-700211:${later.id}`), 'and the newer expiry raises its own');
  });

  test('renewal closed by a shipment cancellation or a capture', async () => {
    for (const evidence of ['cancellation', 'capture']) {
      for (const t of Object.keys(db)) db[t].length = 0;
      const a = alerts();
      const r = row('RA-700212', { status: 'expired', updated_at: iso(clock - H) });
      await a.processRun(summary());
      if (evidence === 'cancellation') db.booking_cancellations.push({ reference_id: 'RA-700212' });
      else row('RA-700212', { status: 'captured', updated_at: iso(clock) });
      await a.processRun(summary());
      assert.ok(!a.open.has(`renewal:RA-700212:${r.id}`), evidence);
    }
  });

  for (const [name, setup, closes] of [
    ['PaymentIntent succeeded (captured untracked)', () => { pis.get('pi_x').status = 'succeeded'; }, false],
    ['PaymentIntent in an uncertain state', () => { pis.get('pi_x').status = 'processing'; }, false],
    ['PaymentIntent of another booking', () => { pis.get('pi_x').status = 'canceled'; pis.get('pi_x').metadata = { reference_id: 'RA-999999' }; }, false],
    ['PaymentIntent without a booking reference', () => { pis.get('pi_x').status = 'canceled'; pis.get('pi_x').metadata = {}; }, false],
    ['PaymentIntent in the other mode', () => { pis.get('pi_x').status = 'canceled'; pis.get('pi_x').livemode = false; }, false],
    ['PaymentIntent missing in Stripe', () => { pis.delete('pi_x'); }, false],
    ['hold verified canceled', () => { pis.get('pi_x').status = 'canceled'; }, true],
    ['a payment row now tracks it', () => { db.payment_authorizations.push({ id: 950, reference_id: 'RA-700213', status: 'authorized', livemode: true, stripe_payment_intent_id: 'pi_x' }); }, true],
  ]) {
    test(`untracked hold: ${name} -> ${closes ? 'closed' : 'stays open'}`, async () => {
      const a = alerts();
      pis.set('pi_x', { id: 'pi_x', status: 'requires_capture', livemode: true, metadata: { reference_id: 'RA-700213' } });
      await a.onUntrackedHold({ sessionId: 'cs_x', referenceId: 'RA-700213', paymentIntentId: 'pi_x' });
      assert.ok(a.open.has('untracked:cs_x'));
      setup();
      await a.processRun(summary());
      assert.equal(!a.open.has('untracked:cs_x'), closes);
    });
  }

  test('untracked check: a failed attempt whose session is not complete is not evidence of resolution', async () => {
    const a = alerts();
    db.payment_authorizations.push({ id: 960, reference_id: 'RA-700214', status: 'failed', livemode: true, stripe_checkout_session_id: 'cs_y', created_at: iso(clock - H) });
    sessions.set('cs_y', { id: 'cs_y', status: 'complete', payment_intent: 'pi_y', client_reference_id: 'RA-700214', livemode: true });
    pis.set('pi_y', { id: 'pi_y', status: 'requires_capture', livemode: true, metadata: { reference_id: 'RA-700214' } });
    await a.processRun(summary());
    assert.ok(a.open.has('untracked:cs_y'));
    sessions.get('cs_y').status = 'open'; // contradictory answer
    await a.processRun(summary());
    assert.ok(a.open.has('untracked:cs_y'), 'still open: its PaymentIntent is still live and untracked');
  });
});

describe('correction 4: staff and owner deliveries are tracked separately', () => {
  test('a failed staff delivery is retried next run even though the owner delivery succeeded', async () => {
    const a = alerts();
    row('RA-700220', { capture_before: iso(clock + 6 * H) }); // owner level at once
    failFor = 'staff@example.test';
    await a.processRun(summary());
    assert.equal(toOwner().length, 1, 'owner delivered');
    assert.equal(toStaff().length, 0, 'staff failed');
    failFor = null;
    await a.processRun(summary());
    assert.equal(toStaff().length, 1, 'staff retried');
    assert.equal(toOwner().length, 1, 'owner not repeated');
  });

  test('a failed owner delivery is retried without repeating the staff alert', async () => {
    const a = alerts();
    row('RA-700221', { capture_before: iso(clock + 6 * H) });
    failFor = 'owner@example.test';
    await a.processRun(summary());
    failFor = null;
    await a.processRun(summary());
    assert.equal(toStaff().length, 1);
    assert.equal(toOwner().length, 1);
  });
});

describe('correction 5: a stalled alert never blocks reconciliation', () => {
  test('hanging email: the reconciliation run ends, the next run starts, alerts stay protected from overlap', async () => {
    clock = Date.now();
    emailMode = 'hang';
    const a = createAuthorizationAlerts({ env: ENV, now: () => clock, log: logger, sendEmail, callTimeoutMs: 30 });
    const rec = createAuthorizationReconciler({ env: { AUTHORIZATION_RECONCILIATION_MODE: 'observe' }, log: logger, now: () => clock, onRunComplete: a.processRun, afterRunWaitMs: 200 });
    row('RA-700230', { capture_before: iso(clock + 6 * H), authorized_at: iso(clock - 3 * H), stripe_payment_intent_id: 'pi_h1' });
    pis.set('pi_h1', { id: 'pi_h1', status: 'requires_capture', livemode: true, metadata: { reference_id: 'RA-700230' } });
    const first = await rec.runOnce();
    assert.ok(first, 'run finished');
    const second = await rec.runOnce();
    assert.ok(second, 'next run was not blocked');
    await a.idle();
    assert.ok(logs.some((m) => m.includes('email timed out')), 'the hung email was abandoned after its time limit');
    emailMode = 'ok';
    await rec.runOnce();
    await a.idle();
    assert.equal(toStaff().length, 1, 'delivered once email works again');
  });

  test('a callback that never settles: the run still ends within its bounded wait', async () => {
    const rec = createAuthorizationReconciler({ env: { AUTHORIZATION_RECONCILIATION_MODE: 'observe' }, log: logger, onRunComplete: () => new Promise(() => {}), afterRunWaitMs: 50 });
    const started = Date.now();
    assert.ok(await rec.runOnce());
    assert.ok(await rec.runOnce(), 'not blocked by the running flag');
    assert.ok(Date.now() - started < 2000);
    assert.ok(logs.some((m) => m.includes('still running after 50 ms; not waited for')));
  });
});

describe('correction 6: per-issue idempotency', () => {
  test('a restarted instance with a different group of issues does not change keys of already-delivered alerts', async () => {
    const one = alerts();
    const rA = row('RA-700240', { capture_before: iso(clock + 40 * H) });
    await one.processRun(summary());
    const keyA = emails.find((e) => e.subject.endsWith('RA-700240')).idempotencyKey;
    const two = alerts(); // restart
    row('RA-700241', { capture_before: iso(clock + 40 * H) });
    await two.processRun(summary());
    const second = emails.slice(1);
    assert.equal(second.find((e) => e.subject.endsWith('RA-700240')).idempotencyKey, keyA, 'same key: Resend refuses the repeat');
    assert.notEqual(second.find((e) => e.subject.endsWith('RA-700241')).idempotencyKey, keyA);
    assert.equal(emails.filter((e) => e.subject.endsWith('RA-700240')).length, 2, 'attempted again, refused by Resend in production');
    assert.ok(rA);
  });

  test('identical content: same idempotency key, same body (so Resend can recognise it)', async () => {
    row('RA-700242', { capture_before: iso(clock + 40 * H) });
    await alerts().processRun(summary());
    clock += 5 * 60 * 1000; // a later restart, minutes after
    await alerts().processRun(summary());
    const [x, y] = emails;
    assert.equal(x.idempotencyKey, y.idempotencyKey);
    assert.equal(x.html, y.html);
    assert.equal(x.subject, y.subject);
  });

  test('Resend replaying an earlier send (original email id returned) counts as delivered', async () => {
    const a = alerts();
    row('RA-700243', { capture_before: iso(clock + 40 * H) });
    emailMode = 'replay';
    await a.processRun(summary());
    await a.processRun(summary());
    assert.equal(attempts.length, 1, 'one attempt; the replay confirmed delivery');
  });
});

describe('Resend idempotency errors are never treated as delivered', () => {
  const RESEND_ERRORS = [
    ['concurrent_idempotent_requests', 'Same idempotency key used while original request is still in progress.'],
    ['invalid_idempotency_key', 'The key must be between 1-256 chars.'],
    ['invalid_idempotent_request', 'Same idempotency key used with a different request payload.'],
    ['validation_error', 'Unrelated failure.'],
  ];
  for (const [name, message] of RESEND_ERRORS) {
    test(`returned error "${name}": not delivered, retried next run`, async () => {
      const a = alerts();
      row('RA-700250', { capture_before: iso(clock + 40 * H) });
      resendError = { name, message };
      await a.processRun(summary());
      assert.equal(toStaff().length, 0);
      assert.ok(logs.some((m) => m.includes(`NOT delivered (${name}`)));
      resendError = null;
      await a.processRun(summary());
      assert.equal(toStaff().length, 1, 'retried and delivered');
      assert.equal(attempts.length, 2);
    });

    test(`thrown error "${name}": not delivered, retried next run`, async () => {
      const a = alerts();
      row('RA-700251', { capture_before: iso(clock + 40 * H) });
      resendThrow = { name, message };
      await a.processRun(summary());
      assert.equal(toStaff().length, 0);
      resendThrow = null;
      await a.processRun(summary());
      assert.equal(toStaff().length, 1);
    });
  }

  test('an unconfirmed result (no response) is not delivered', async () => {
    const a = alerts();
    row('RA-700252', { capture_before: iso(clock + 40 * H) });
    emailMode = 'unconfirmed';
    await a.processRun(summary());
    emailMode = 'ok';
    await a.processRun(summary());
    assert.equal(toStaff().length, 1);
    assert.equal(attempts.length, 2);
  });

  test('reviewer reproduction: concurrent_idempotent_requests on staff while the owner succeeds -> staff retried next run', async () => {
    const a = alerts();
    row('RA-700253', { capture_before: iso(clock + 6 * H) }); // owner level at once
    failFor = 'staff@example.test';
    failForError = { name: 'concurrent_idempotent_requests', message: 'Same idempotency key used while original request is still in progress.' };
    await a.processRun(summary());
    assert.equal(toOwner().length, 1, 'owner delivered');
    assert.equal(toStaff().length, 0, 'staff not delivered');
    failFor = null; failForError = null;
    await a.processRun(summary());
    assert.equal(toStaff().length, 1, 'staff retried and delivered');
    assert.equal(toOwner().length, 1, 'owner not repeated');
  });

  test('owner delivery fails with invalid_idempotent_request while staff succeeds -> owner retried next run', async () => {
    const a = alerts();
    row('RA-700254', { capture_before: iso(clock + 6 * H) });
    failFor = 'owner@example.test';
    failForError = { name: 'invalid_idempotent_request', message: 'Same idempotency key used with a different request payload.' };
    await a.processRun(summary());
    assert.equal(toStaff().length, 1);
    assert.equal(toOwner().length, 0);
    failFor = null; failForError = null;
    await a.processRun(summary());
    assert.equal(toOwner().length, 1, 'owner retried');
    assert.equal(toStaff().length, 1, 'staff not repeated');
  });
});

// ---------- production hotfix: queries must use real columns ----------
describe('hotfix: Phase 2D queries match the real schema', () => {
  test('the test database rejects nonexistent columns and invalid ordering, as production does', async () => {
    const sel = await from('booking_cancellations').select('id, reference_id').order('reference_id').range(0, 9);
    assert.equal(sel.error?.message, 'column booking_cancellations.id does not exist', 'the exact production error');
    const ord = await from('booking_cancellations').select('reference_id').order('id').range(0, 9);
    assert.equal(ord.error?.message, 'column booking_cancellations.id does not exist', 'ordering by id is invalid too');
    const filt = await from('payment_authorizations').select('id').eq('nonexistent', 1);
    assert.match(filt.error?.message, /column payment_authorizations\.nonexistent does not exist/);
    const ok = await from('booking_cancellations').select('reference_id').order('reference_id').range(0, 9);
    assert.equal(ok.error, null);
  });

  test('reproduction: renewal detection runs against the real booking_cancellations columns', async () => {
    row('RA-700300', { status: 'expired', stripe_payment_intent_id: 'pi_rn', updated_at: iso(clock - 2 * H), canceled_at: iso(clock - 2 * H) });
    row('RA-700301', { status: 'expired', updated_at: iso(clock - 2 * H) });
    db.booking_cancellations.push({ reference_id: 'RA-700301', cancellation_status: 'completed' });
    await alerts().processRun(summary());
    assert.ok(!logs.some((m) => m.includes('renewals check failed')), logs.join('\n'));
    assert.ok(!logs.some((m) => m.includes('does not exist')));
    assert.equal(toStaff().length, 1, 'renewal alert for the uncanceled booking only');
    assert.match(toStaff()[0].html, /Expired authorization: renewal review needed[\s\S]*RA-700300/);
    assert.doesNotMatch(toStaff()[0].html, /RA-700301/, 'the canceled booking is not a renewal');
  });

  test('cancellation lookups page by the primary key across more than one page of bookings', async () => {
    for (let i = 0; i < 150; i++) {
      const ref = `RA-72${String(i).padStart(4, '0')}`;
      row(ref, { status: 'expired', updated_at: iso(clock - 2 * H) });
      if (i % 2 === 1) db.booking_cancellations.push({ reference_id: ref });
    }
    const a = alerts();
    await a.processRun(summary());
    assert.ok(!logs.some((m) => m.includes('check failed')));
    assert.equal([...a.open.keys()].filter((k) => k.startsWith('renewal:')).length, 75, 'only the 75 uncanceled bookings');
  });

  test('every Phase 2D check runs without schema errors (deadlines, renewals, untracked, reconciliation, re-checks)', async () => {
    row('RA-700310', { capture_before: iso(clock + 20 * H) });
    row('RA-700311', { status: 'expired', updated_at: iso(clock - H) });
    db.payment_authorizations.push({ id: 990, reference_id: 'RA-700312', status: 'failed', livemode: true, stripe_checkout_session_id: 'cs_s', created_at: iso(clock - H), updated_at: iso(clock - H) });
    sessions.set('cs_s', { id: 'cs_s', status: 'complete', payment_intent: 'pi_s', client_reference_id: 'RA-700312', livemode: true });
    pis.set('pi_s', { id: 'pi_s', status: 'requires_capture', livemode: true, metadata: { reference_id: 'RA-700312' } });
    const a = alerts();
    await a.processRun(summary({ issues: [{ key: 'row:990:mismatch', message: 'mm' }], rowRefs: new Map([[990, 'RA-700312']]) }));
    await a.processRun(summary());
    assert.ok(!logs.some((m) => m.includes('check failed') || m.includes('does not exist')), logs.filter((m) => m.includes('failed')).join('\n'));
  });
});
