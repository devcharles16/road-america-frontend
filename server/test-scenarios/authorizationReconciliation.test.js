// RA-01 Phase 2C: authorization reconciliation (payments/authorizationReconciler.js), with the REAL
// shared webhook handlers (routes/stripeWebhookRouter.js) and payment modules, against:
//   - an in-memory stand-in for the Supabase tables, which counts every write and can cap
//     responses like PostgREST's max-rows setting;
//   - a simulated Stripe (retrieve only is legitimate; any other call is recorded as a violation);
//   - a simulated HubSpot ticket store (search by Quote Number, writes recorded), with the same
//     exactly-one-ticket rule as the real sync.
// All data is synthetic. Nothing external is contacted.
import { test, describe, mock, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeRpc, cancellationHubspotStubs } from './helpers/cancellationFakes.js';

// ---------- in-memory database (counts writes) ----------
const db = { quotes: [], booking_selections: [], booking_details: [], payment_authorizations: [], booking_cancellations: [], shipments: [] };
let nextId = 1;
const writes = [];
let beforeRead = null; // optional hook run before a payment_authorizations read
let maxRows = Infinity; // simulated server-side response cap
function from(table) {
  const st = { op: null, filters: [], payload: null, returning: false, single: false, order: null, range: null };
  const exec = async () => {
    if (st.op === 'select' && table === 'payment_authorizations' && beforeRead) { const h = beforeRead; beforeRead = null; await h(); }
    const rows = db[table];
    const matched = rows.filter((r) => st.filters.every((f) => f(r)));
    if (st.op === 'insert') { writes.push([table, 'insert']); rows.push({ id: nextId++, ...st.payload }); return { data: null, error: null }; }
    if (st.op === 'update') {
      writes.push([table, 'update', st.payload]);
      matched.forEach((r) => Object.assign(r, st.payload));
      const out = matched.map((r) => ({ ...r }));
      return { data: st.returning ? (st.single ? out[0] ?? null : out) : null, error: null };
    }
    let sorted = matched;
    if (st.order) { const [c, asc] = st.order; sorted = [...matched].sort((x, y) => (x[c] < y[c] ? -1 : x[c] > y[c] ? 1 : 0) * (asc ? 1 : -1)); }
    if (st.range) sorted = sorted.slice(st.range[0], st.range[1] + 1);
    if (!st.single) sorted = sorted.slice(0, maxRows);
    const out = sorted.map((r) => ({ ...r }));
    return { data: st.single ? out[0] ?? null : out, error: null };
  };
  const b = {
    select() { if (st.op === null) st.op = 'select'; else st.returning = true; return b; },
    update(p) { st.op = 'update'; st.payload = p; return b; },
    insert(p) { st.op = 'insert'; st.payload = p; return b; },
    eq(c, v) { st.filters.push((r) => r[c] === v); return b; },
    in(c, a) { st.filters.push((r) => a.includes(r[c])); return b; },
    gte(c, v) { st.filters.push((r) => r[c] != null && r[c] >= v); return b; },
    order(c, o) { st.order = [c, o?.ascending !== false]; return b; }, limit() { return b; },
    range(a, z) { st.range = [a, z]; return b; },
    maybeSingle() { st.single = true; return b; }, single() { st.single = true; return b; },
    then(res, rej) { return exec().then(res, rej); },
  };
  return b;
}
const rpc = makeRpc(db);
const countedRpc = async (...a) => { writes.push(['rpc', a[0]]); return rpc(...a); };

// ---------- simulated Stripe ----------
const pis = new Map();
const sessions = new Map();
const charges = new Map();
const stripeCalls = [];
const violations = []; // any Stripe call other than a retrieve
const down = { pi: new Set(), session: new Set(), all: false };
let beforeSessionRetrieve = null;
let beforePiRetrieve = null;
const substitute = new Map(); // id -> id of a different object Stripe "returns"
const fail = () => Object.assign(new Error('Stripe unreachable'), { type: 'StripeConnectionError' });
const violation = (name) => async (...a) => { violations.push([name, a[0]]); return {}; };
const fakeStripe = {
  paymentIntents: {
    async retrieve(id, params) {
      stripeCalls.push(['pi.retrieve', id]);
      if (beforePiRetrieve) { const h = beforePiRetrieve; beforePiRetrieve = null; await h(); }
      if (down.all || down.pi.has(id)) throw fail();
      const pi = pis.get(substitute.get(id) || id);
      if (!pi) throw Object.assign(new Error(`No such payment_intent: '${id}'`), { type: 'StripeInvalidRequestError', code: 'resource_missing' });
      const copy = structuredClone(pi);
      if (params?.expand?.includes('latest_charge') && copy.latest_charge) copy.latest_charge = structuredClone(charges.get(copy.latest_charge));
      return copy;
    },
    cancel: violation('pi.cancel'), capture: violation('pi.capture'), confirm: violation('pi.confirm'), create: violation('pi.create'), update: violation('pi.update'),
  },
  checkout: {
    sessions: {
      async retrieve(id) {
        stripeCalls.push(['session.retrieve', id]);
        if (beforeSessionRetrieve) { const h = beforeSessionRetrieve; beforeSessionRetrieve = null; await h(); }
        if (down.all || down.session.has(id)) throw fail();
        const s = sessions.get(substitute.get(id) || id);
        if (!s) throw Object.assign(new Error(`No such checkout.session: '${id}'`), { type: 'StripeInvalidRequestError', code: 'resource_missing' });
        return structuredClone(s);
      },
      create: violation('session.create'), expire: violation('session.expire'),
    },
  },
};
let stripeEnvironment = 'live';

// ---------- simulated HubSpot ----------
const tickets = []; // { id, quote_number, customer_card_hold_status }
const hubspotWrites = [];
const hubspotReads = [];
const hubspotDown = { read: false };
const ambiguousRefs = new Set(); // references the batch search reports as ambiguous (null)
let onHubspotRead = null;
async function getCardHoldStatusesForQuoteNumbers(refs) {
  hubspotReads.push([...refs]);
  if (onHubspotRead) { const h = onHubspotRead; onHubspotRead = null; await h(); }
  if (hubspotDown.read) throw new Error('HubSpot ticket search failed (HTTP 503)');
  return new Map(refs.map((r) => [r, ambiguousRefs.has(r) ? null : tickets.filter((t) => t.quote_number === r).map((t) => ({ ticketId: t.id, cardHoldStatus: t.customer_card_hold_status ?? null }))]));
}
async function writeCardHoldStatusToTicket(ticketId, ref, status) {
  hubspotWrites.push(['reconciler', ref, status]);
  const t = tickets.find((x) => x.id === ticketId);
  if (t) t.customer_card_hold_status = status;
  return true;
}
async function syncCardHoldStatusToHubspot(ref, status) { // the existing sync used by the handlers
  hubspotWrites.push(['sync', ref, status]);
  const matches = tickets.filter((t) => t.quote_number === ref);
  if (matches.length === 1) matches[0].customer_card_hold_status = status;
}
const noop = async () => null;

mock.module('../supabaseClient.js', { exports: { default: { from, rpc: countedRpc } } });
const realStripeClient = await import('../utils/stripeClient.js?real-for-tests');
mock.module('../utils/stripeClient.js', { exports: { getStripeClient: () => fakeStripe, getStripeEnvironment: () => stripeEnvironment, isAmbiguousStripeError: realStripeClient.isAmbiguousStripeError, validateStripeKeyEnvironment: realStripeClient.validateStripeKeyEnvironment } });
mock.module('../utils/hubspotTickets.js', {
  exports: {
    getCardHoldStatusesForQuoteNumbers, writeCardHoldStatusToTicket, syncCardHoldStatusToHubspot,
    normalizeQuoteNumberForSearch: (v) => String(v ?? '').trim().toLowerCase(), // same as the real helper
    finalizeCaptureOutcome: noop, resolveTicketId: noop, getLatestTrackingStatusFromHubspot: noop,
    syncBookingDetailsToHubspot: noop, syncSelectedPackageToHubspot: noop,
    selectLatestPropertyHistoryEntry: () => null, formatPoc: () => '', toHubspotDateMillis: () => null,
    ...cancellationHubspotStubs(noop),
  },
});

const {
  createAuthorizationReconciler, parseReconciliationMode, readOnlyStripe, STARTUP_DELAY_MS, HOUR_MS,
  MAX_ROWS_PER_RUN, MAX_BOOKINGS_PER_RUN,
} = await import('../payments/authorizationReconciler.js');
const { handleCheckoutSessionCompleted, handlePaymentIntentCanceled } = await import('../routes/stripeWebhookRouter.js');

// ---------- helpers ----------
const MIN = 60 * 1000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const nowS = () => Math.floor(Date.now() / 1000);
const PRIVATE = { email: 'private-customer@example.com', name: 'Private Customer' };
const logs = [];
const logger = { log: (m) => logs.push(['log', m]), error: (m) => logs.push(['error', m]), warn: (m) => logs.push(['warn', m]) };
const reviews = () => logs.filter(([k, m]) => k === 'error' && m.includes('REVIEW:')).map(([, m]) => m);
const wouldCorrect = () => logs.filter(([, m]) => m.includes('observe: would')).map(([, m]) => m);
let clockOffset = 0;
const reconciler = (mode) => createAuthorizationReconciler({ env: { AUTHORIZATION_RECONCILIATION_MODE: mode }, log: logger, now: () => Date.now() + clockOffset });
const laterRun = async (rec, minutes = 11) => { clockOffset += minutes * MIN; return rec.runOnce(); };
const businessWrites = () => writes.length + hubspotWrites.length;
const row = (id) => db.payment_authorizations.find((r) => r.id === id);
const syncWrites = () => hubspotWrites.filter(([w]) => w === 'sync');

function seedBooking(ref, { pkg = 'gold', gold = 1850, silverToRa = 51.81, details = 'ready_for_payment', canceled = false } = {}) {
  db.quotes.push({ reference_id: ref, gold_total_price: gold, silver_paid_to_ra: silverToRa, customer_email: PRIVATE.email, first_name: PRIVATE.name });
  db.booking_selections.push({ reference_id: ref, package: pkg });
  db.booking_details.push({ reference_id: ref, status: details, pending_customer_confirmation: false });
  if (canceled) db.booking_cancellations.push({ reference_id: ref, cancellation_status: 'in_progress' });
}
function seedRow(ref, { status, pi = null, session, livemode = true, amount = 185000, authorizedAt = null, created = 2 * HOUR_MS, updated = created, reason = null, pkg = 'gold' }) {
  const id = nextId++;
  const r = {
    id, reference_id: ref, package: pkg, amount_cents: amount, status, status_reason: reason, livemode,
    stripe_payment_intent_id: pi, stripe_checkout_session_id: session === undefined ? `cs_row${id}` : session, authorized_at: authorizedAt,
    created_at: ago(created), updated_at: ago(updated),
  };
  db.payment_authorizations.push(r);
  return r;
}
function seedPi(id, { status = 'requires_capture', amount = 185000, ref, reason = null, livemode = true, captureBefore = nowS() + 6 * 24 * 3600, metadata } = {}) {
  charges.set(`ch_${id}`, { id: `ch_${id}`, payment_method_details: { card: { capture_before: captureBefore } } });
  pis.set(id, { id, status, amount, cancellation_reason: reason, livemode, metadata: metadata ?? { reference_id: ref }, latest_charge: `ch_${id}` });
}
function seedSession(id, { status = 'open', pi = null, ref, livemode = true } = {}) {
  sessions.set(id, { id, status, payment_intent: pi, client_reference_id: ref, livemode });
}
const ticket = (ref, status, id = `T-${ref}`) => { tickets.push({ id, quote_number: ref, customer_card_hold_status: status }); return id; };
const ticketStatus = (ref) => tickets.find((t) => t.quote_number === ref)?.customer_card_hold_status;
const detailsStatus = (ref) => db.booking_details.find((d) => d.reference_id === ref)?.status;

beforeEach(() => {
  for (const t of Object.keys(db)) db[t].length = 0;
  pis.clear(); sessions.clear(); charges.clear(); substitute.clear(); stripeCalls.length = 0; violations.length = 0; writes.length = 0;
  tickets.length = 0; hubspotWrites.length = 0; hubspotReads.length = 0; logs.length = 0; ambiguousRefs.clear();
  down.pi.clear(); down.session.clear(); down.all = false; hubspotDown.read = false;
  beforeRead = null; beforeSessionRetrieve = null; beforePiRetrieve = null; onHubspotRead = null;
  stripeEnvironment = 'live'; clockOffset = 0; maxRows = Infinity;
});
after(() => assert.deepEqual(violations, [], 'no Stripe financial or write call was ever made'));

/** A booking whose hold expired in Stripe while its webhook (and HubSpot write) was missed. */
function expiredHoldBooking(ref = 'RA-900001') {
  seedBooking(ref, { details: 'payment_authorized' });
  const r = seedRow(ref, { status: 'authorized', pi: `pi_${ref}`, authorizedAt: ago(8 * 24 * HOUR_MS), created: 8 * 24 * HOUR_MS });
  seedPi(`pi_${ref}`, { status: 'canceled', reason: 'expired', ref });
  ticket(ref, 'Authorized');
  return r;
}

// ---------- modes ----------
describe('reconciliation modes', () => {
  test('mode parsing: default off; invalid values fail safely to off', () => {
    assert.deepEqual(parseReconciliationMode(undefined), { mode: 'off', invalid: false });
    assert.deepEqual(parseReconciliationMode(''), { mode: 'off', invalid: false });
    for (const v of ['off', 'observe', 'active', ' Active ', 'OBSERVE']) assert.equal(parseReconciliationMode(v).invalid, false, v);
    for (const v of ['on', 'true', '1', 'activ', 'dry-run']) assert.deepEqual(parseReconciliationMode(v), { mode: 'off', invalid: true }, v);
  });

  test('off (and invalid) mode performs no reconciliation and schedules nothing', async () => {
    expiredHoldBooking();
    for (const mode of [undefined, 'off', 'bogus']) {
      const rec = reconciler(mode);
      assert.deepEqual(await rec.runOnce(), { mode: 'off', skipped: true });
      let scheduled = 0;
      assert.equal(rec.start({ setTimeoutImpl: () => { scheduled++; }, setIntervalImpl: () => { scheduled++; } }), null);
      assert.equal(scheduled, 0);
    }
    assert.equal(stripeCalls.length, 0);
    assert.equal(businessWrites(), 0);
    assert.ok(logs.some(([k, m]) => k === 'error' && m.includes('unsupported value')), 'invalid value reported');
  });

  test('scheduling: first run five minutes after start, then hourly, timers unref-ed', () => {
    const calls = []; let unrefs = 0;
    const timer = () => ({ unref: () => { unrefs++; } });
    reconciler('observe').start({ setTimeoutImpl: (fn, ms) => { calls.push(['timeout', ms]); return timer(); }, setIntervalImpl: (fn, ms) => { calls.push(['interval', ms]); return timer(); } });
    assert.deepEqual(calls, [['timeout', STARTUP_DELAY_MS], ['interval', HOUR_MS]]);
    assert.equal(STARTUP_DELAY_MS, 5 * MIN);
    assert.equal(unrefs, 2);
  });

  test('overlap protection: a run never starts while another is in progress', async () => {
    expiredHoldBooking();
    const rec = reconciler('observe');
    const [a, b] = await Promise.all([rec.runOnce(), rec.runOnce()]);
    assert.ok((a === null) !== (b === null), 'exactly one run');
  });

  test('observe mode: reports every correction, writes nothing, contacts nothing but Stripe reads and a HubSpot read', async () => {
    expiredHoldBooking('RA-900001');
    seedBooking('RA-900002');
    seedRow('RA-900002', { status: 'pending', session: 'cs_abandoned', created: 30 * HOUR_MS });
    seedSession('cs_abandoned', { status: 'expired', ref: 'RA-900002' });
    seedBooking('RA-900003');
    seedRow('RA-900003', { status: 'pending', session: 'cs_paid', created: 20 * MIN });
    seedSession('cs_paid', { status: 'complete', pi: 'pi_paid', ref: 'RA-900003' });
    seedPi('pi_paid', { ref: 'RA-900003' });
    seedBooking('RA-900004');
    seedRow('RA-900004', { status: 'canceled', reason: 'expired', pi: 'pi_old', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 2 * 24 * HOUR_MS });
    seedPi('pi_old', { status: 'canceled', reason: 'expired', ref: 'RA-900004' });
    ticket('RA-900004', 'Authorized');

    const summary = await reconciler('observe').runOnce();
    assert.equal(businessWrites(), 0, 'zero database or HubSpot writes');
    assert.deepEqual(violations, []);
    assert.equal(summary.wouldCorrect, 4);
    assert.equal(summary.corrected, 0);
    const text = wouldCorrect().join('\n');
    assert.match(text, /attempt #\d+ \(RA-900001\)'s hold expired in Stripe/);
    assert.match(text, /close attempt #\d+ \(RA-900002\): its Checkout Session expired unpaid/);
    assert.match(text, /record the missed authorization for attempt #\d+ \(RA-900003\)/);
    assert.match(text, /set HubSpot Card Hold Status for RA-900004 to "Not Authorized" \(was "Authorized"\)/);
    assert.ok(logs.every(([, m]) => !m.includes(PRIVATE.email) && !m.includes(PRIVATE.name)), 'no customer details logged');
    assert.equal(db.payment_authorizations[0].status, 'authorized', 'unchanged');
    assert.equal(ticketStatus('RA-900004'), 'Authorized', 'unchanged');
  });
});

// ---------- Pass A: Stripe -> Supabase ----------
describe('active: Stripe -> Supabase', () => {
  test('expired hold with a missed webhook: recorded and unlocked; HubSpot corrected only by the HubSpot pass, after the settle window', async () => {
    const r = expiredHoldBooking('RA-900010');
    const rec = reconciler('active');
    await rec.runOnce();
    assert.equal(r.status, 'expired');
    assert.equal(r.status_reason, 'expired');
    assert.equal(detailsStatus('RA-900010'), 'ready_for_payment', 'booking data kept; renewal possible');
    assert.deepEqual(syncWrites(), [], 'the shared handler did not write HubSpot');
    assert.equal(ticketStatus('RA-900010'), 'Authorized', 'not yet: the change is still settling');
    await laterRun(rec);
    assert.equal(ticketStatus('RA-900010'), 'Not Authorized');
    assert.deepEqual(hubspotWrites, [['reconciler', 'RA-900010', 'Not Authorized']]);
    assert.deepEqual(violations, []);
  });

  test('hold released outside the flow (requested_by_customer): recorded as canceled', async () => {
    seedBooking('RA-900011', { details: 'payment_authorized' });
    const r = seedRow('RA-900011', { status: 'authorized', pi: 'pi_r', authorizedAt: ago(2 * 24 * HOUR_MS) });
    seedPi('pi_r', { status: 'canceled', reason: 'requested_by_customer', ref: 'RA-900011' });
    await reconciler('active').runOnce();
    assert.equal(r.status, 'canceled');
  });

  test('live hold: nothing changes', async () => {
    seedBooking('RA-900012', { details: 'payment_authorized' });
    seedRow('RA-900012', { status: 'authorized', pi: 'pi_l', authorizedAt: ago(HOUR_MS) });
    seedPi('pi_l', { ref: 'RA-900012' });
    ticket('RA-900012', 'Authorized');
    const summary = await reconciler('active').runOnce();
    assert.equal(businessWrites(), 0);
    assert.equal(summary.corrected, 0);
  });

  test('pending sessions: younger than 15 minutes untouched; older open untouched; older expired closed', async () => {
    seedBooking('RA-900020'); seedBooking('RA-900021'); seedBooking('RA-900022');
    const young = seedRow('RA-900020', { status: 'pending', session: 'cs_young', created: 14 * MIN });
    seedSession('cs_young', { status: 'expired', ref: 'RA-900020' });
    const open = seedRow('RA-900021', { status: 'pending', session: 'cs_open', created: 16 * MIN });
    seedSession('cs_open', { status: 'open', ref: 'RA-900021' });
    const gone = seedRow('RA-900022', { status: 'pending', session: 'cs_gone', created: 25 * HOUR_MS });
    seedSession('cs_gone', { status: 'expired', ref: 'RA-900022' });
    await reconciler('active').runOnce();
    assert.ok(!stripeCalls.some(([, id]) => id === 'cs_young'), 'younger than 15 minutes: not even read');
    assert.equal(young.status, 'pending');
    assert.equal(open.status, 'pending', 'open session untouched');
    assert.equal(gone.status, 'failed');
    assert.equal(gone.status_reason, 'Checkout session expired without completing payment');
  });

  test('missed successful authorization: recovered on the first eligible run; HubSpot "Authorized" by the HubSpot pass later', async () => {
    seedBooking('RA-900030', { pkg: 'silver' });
    const r = seedRow('RA-900030', { status: 'pending', session: 'cs_ok', created: 16 * MIN, amount: 5181, pkg: 'silver' });
    seedSession('cs_ok', { status: 'complete', pi: 'pi_ok', ref: 'RA-900030' });
    const deadline = nowS() + 6 * 24 * 3600;
    seedPi('pi_ok', { amount: 5181, ref: 'RA-900030', captureBefore: deadline });
    ticket('RA-900030', 'Not Authorized');
    const rec = reconciler('active');
    await rec.runOnce();
    assert.equal(r.status, 'authorized');
    assert.equal(r.stripe_payment_intent_id, 'pi_ok');
    assert.equal(r.capture_before, new Date(deadline * 1000).toISOString(), 'Stripe deadline recorded (Phase 1)');
    assert.equal(detailsStatus('RA-900030'), 'payment_authorized');
    assert.deepEqual(syncWrites(), [], 'no HubSpot write from the shared handler');
    await laterRun(rec);
    assert.equal(ticketStatus('RA-900030'), 'Authorized');
    const before = businessWrites();
    await laterRun(rec); await laterRun(rec);
    assert.equal(businessWrites(), before, 'later runs change nothing');
    assert.deepEqual(violations, []);
  });

  test('missed completed checkout at a changed price: recorded as an amount mismatch, hold left in place', async () => {
    seedBooking('RA-900031', { pkg: 'silver', silverToRa: 60 });
    const r = seedRow('RA-900031', { status: 'pending', session: 'cs_mm', created: 16 * MIN, amount: 5181, pkg: 'silver' });
    seedSession('cs_mm', { status: 'complete', pi: 'pi_mm', ref: 'RA-900031' });
    seedPi('pi_mm', { amount: 5181, ref: 'RA-900031' });
    await reconciler('active').runOnce();
    assert.equal(r.status, 'amount_mismatch');
    assert.equal(r.stripe_payment_intent_id, 'pi_mm');
    assert.equal(pis.get('pi_mm').status, 'requires_capture', 'never released');
    assert.ok(reviews().some((m) => m.includes('amount differs')));
  });

  test('completed checkout for a canceled booking: never released by reconciliation; left pending for the cancellation flow', async () => {
    seedBooking('RA-900032', { canceled: true });
    const r = seedRow('RA-900032', { status: 'pending', session: 'cs_cx', created: 16 * MIN });
    seedSession('cs_cx', { status: 'complete', pi: 'pi_cx', ref: 'RA-900032' });
    seedPi('pi_cx', { ref: 'RA-900032' });
    await reconciler('active').runOnce();
    assert.equal(r.status, 'pending');
    assert.equal(pis.get('pi_cx').status, 'requires_capture');
    assert.deepEqual(violations, []);
    assert.ok(reviews().some((m) => m.includes('canceled booking')));
  });

  test('the shared handler itself, called in reconciliation form for a canceled booking, initiates nothing', async () => {
    seedBooking('RA-900036', { canceled: true });
    const r = seedRow('RA-900036', { status: 'pending', session: 'cs_h', created: 16 * MIN });
    seedSession('cs_h', { status: 'complete', pi: 'pi_h', ref: 'RA-900036' });
    seedPi('pi_h', { ref: 'RA-900036' });
    const outcome = await handleCheckoutSessionCompleted(sessions.get('cs_h'), { stripe: readOnlyStripe(fakeStripe), reconciliation: true });
    assert.equal(outcome, 'canceled_booking_review');
    assert.equal(r.status, 'pending');
    assert.deepEqual(violations, []);
  });

  test('duplicate authorization found while recovering: reported, never canceled', async () => {
    seedBooking('RA-900033');
    seedRow('RA-900033', { status: 'authorized', pi: 'pi_first', authorizedAt: ago(2 * HOUR_MS) });
    seedPi('pi_first', { ref: 'RA-900033' });
    const late = seedRow('RA-900033', { status: 'pending', session: 'cs_dup', created: 16 * MIN });
    seedSession('cs_dup', { status: 'complete', pi: 'pi_dup', ref: 'RA-900033' });
    seedPi('pi_dup', { ref: 'RA-900033' });
    const handlerErrors = [];
    const realError = console.error;
    console.error = (...a) => handlerErrors.push(a.map(String).join(' '));
    try { await reconciler('active').runOnce(); } finally { console.error = realError; }
    assert.equal(late.status, 'authorized');
    assert.equal(pis.get('pi_dup').status, 'requires_capture');
    assert.deepEqual(violations, []);
    assert.ok(handlerErrors.some((m) => m.includes('during reconciliation') && m.includes('Not canceled automatically')));
  });

  test('race: the webhook records the completion while reconciliation is reading Stripe', async () => {
    seedBooking('RA-900034');
    const r = seedRow('RA-900034', { status: 'pending', session: 'cs_race', created: 16 * MIN });
    seedSession('cs_race', { status: 'complete', pi: 'pi_race', ref: 'RA-900034' });
    seedPi('pi_race', { ref: 'RA-900034' });
    beforeSessionRetrieve = () => handleCheckoutSessionCompleted({ id: 'cs_race', client_reference_id: 'RA-900034', payment_intent: 'pi_race' });
    await reconciler('active').runOnce();
    assert.equal(r.status, 'authorized');
    assert.equal(hubspotWrites.filter(([, ref, s]) => ref === 'RA-900034' && s === 'Authorized').length, 1, 'recorded once (by the webhook)');
  });

  test('race: a cancellation claims the row first; reconciliation leaves it to the cancellation flow', async () => {
    seedBooking('RA-900035');
    const r = seedRow('RA-900035', { status: 'pending', session: 'cs_claim', created: 16 * MIN });
    seedSession('cs_claim', { status: 'complete', pi: 'pi_claim', ref: 'RA-900035' });
    seedPi('pi_claim', { ref: 'RA-900035' });
    beforeSessionRetrieve = () => { r.status = 'canceling'; db.booking_cancellations.push({ reference_id: 'RA-900035' }); };
    await reconciler('active').runOnce();
    assert.equal(r.status, 'canceling');
    assert.deepEqual(violations, []);
  });

  test('amount mismatch whose hold ended: resolved; still-live mismatch: review only', async () => {
    seedBooking('RA-900040'); seedBooking('RA-900041');
    const ended = seedRow('RA-900040', { status: 'amount_mismatch', pi: 'pi_me', reason: 'PaymentIntent amount 5181 does not match currently expected 6000' });
    seedPi('pi_me', { status: 'canceled', reason: 'expired', ref: 'RA-900040' });
    const live = seedRow('RA-900041', { status: 'amount_mismatch', pi: 'pi_ml' });
    seedPi('pi_ml', { ref: 'RA-900041' });
    ticket('RA-900041', 'Not Authorized');
    await reconciler('active').runOnce();
    assert.equal(ended.status, 'expired');
    assert.match(ended.status_reason, /^PaymentIntent amount 5181 does not match currently expected 6000 \| Hold ended in Stripe/);
    assert.equal(live.status, 'amount_mismatch');
    assert.ok(reviews().some((m) => m.includes('unresolved amount mismatch')));
    assert.equal(ticketStatus('RA-900041'), 'Not Authorized', 'HubSpot never touched for a mismatch');
  });

  test('succeeded, unknown status, missing PaymentIntent, stuck and uncertain rows: review only', async () => {
    seedBooking('RA-900050');
    const s = seedRow('RA-900050', { status: 'authorized', pi: 'pi_s' });
    seedPi('pi_s', { status: 'succeeded', ref: 'RA-900050' });
    const u = seedRow('RA-900051', { status: 'authorized', pi: 'pi_u' });
    seedPi('pi_u', { status: 'requires_action', ref: 'RA-900051' });
    const m = seedRow('RA-900052', { status: 'authorized', pi: 'pi_missing' });
    const stuck = seedRow('RA-900053', { status: 'capturing', updated: 2 * HOUR_MS });
    const fresh = seedRow('RA-900054', { status: 'canceling', updated: 10 * MIN });
    const unc = seedRow('RA-900055', { status: 'cancel_uncertain' });
    await reconciler('active').runOnce();
    for (const r of [s, u, m, stuck, fresh, unc]) assert.ok(['authorized', 'capturing', 'canceling', 'cancel_uncertain'].includes(r.status), 'unchanged');
    const text = reviews().join('\n');
    assert.match(text, /shows it captured/);
    assert.match(text, /Stripe shows "requires_action"/);
    assert.match(text, /could not be verified in Stripe \(No such payment_intent/);
    assert.match(text, /"capturing" for over an hour/);
    assert.ok(!text.includes(`#${fresh.id} `), 'recent canceling is not flagged');
    assert.match(text, /"cancel_uncertain"; staff must confirm/);
    assert.equal(writes.length, 0);
  });

  test('one failing row does not stop the others', async () => {
    seedBooking('RA-900060', { details: 'payment_authorized' });
    seedRow('RA-900060', { status: 'authorized', pi: 'pi_down' });
    down.pi.add('pi_down');
    const ok = expiredHoldBooking('RA-900061');
    await reconciler('active').runOnce();
    assert.equal(ok.status, 'expired');
    assert.ok(reviews().some((m) => m.includes('RA-900060') && m.includes('could not be verified')));
  });

  test('live/test separation: rows of the other Stripe mode are never checked or changed', async () => {
    seedBooking('RA-900070', { details: 'payment_authorized' });
    const t = seedRow('RA-900070', { status: 'authorized', pi: 'pi_test', livemode: false });
    seedPi('pi_test', { status: 'canceled', reason: 'expired', ref: 'RA-900070', livemode: false });
    ticket('RA-900070', 'Not Authorized');
    const summary = await reconciler('active').runOnce();
    assert.equal(summary.otherMode, 1);
    assert.equal(t.status, 'authorized');
    assert.ok(!stripeCalls.some(([, id]) => id === 'pi_test'));
    assert.equal(ticketStatus('RA-900070'), 'Not Authorized');
    stripeEnvironment = 'sandbox';
    const live = expiredHoldBooking('RA-900071');
    await reconciler('active').runOnce();
    assert.equal(live.status, 'authorized', 'a sandbox server ignores live rows');
  });
});

// ---------- Pass B: Supabase -> HubSpot ----------
describe('active: HubSpot Card Hold Status', () => {
  test('restored ticket (historical canceled row with reason "expired"): missing first, corrected once restored', async () => {
    seedBooking('RA-900100');
    seedRow('RA-900100', { status: 'canceled', reason: 'expired', pi: 'pi_h', authorizedAt: ago(10 * 24 * HOUR_MS), created: 10 * 24 * HOUR_MS, updated: 3 * 24 * HOUR_MS });
    seedPi('pi_h', { status: 'canceled', reason: 'expired', ref: 'RA-900100' });
    const rec = reconciler('active');
    await rec.runOnce(); // ticket deleted
    assert.ok(reviews().some((m) => m.includes('no HubSpot ticket has Quote Number RA-900100')));
    assert.equal(hubspotWrites.length, 0);
    ticket('RA-900100', 'Authorized'); // restored with its old value
    await laterRun(rec, 60);
    assert.equal(ticketStatus('RA-900100'), 'Not Authorized');
    assert.deepEqual(hubspotWrites, [['reconciler', 'RA-900100', 'Not Authorized']]);
    await laterRun(rec, 60);
    assert.equal(hubspotWrites.length, 1, 'no further change');
    assert.equal(writes.length, 0, 'no database change');
  });

  test('live hold but HubSpot says "Not Authorized" (a failed earlier write): corrected to "Authorized"', async () => {
    seedBooking('RA-900101', { details: 'payment_authorized' });
    seedRow('RA-900101', { status: 'authorized', pi: 'pi_a', authorizedAt: ago(2 * HOUR_MS) });
    seedPi('pi_a', { ref: 'RA-900101' });
    ticket('RA-900101', 'Not Authorized');
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900101'), 'Authorized');
  });

  test('Stripe unavailable while HubSpot shows "Authorized": no change, reported', async () => {
    seedBooking('RA-900102');
    seedRow('RA-900102', { status: 'expired', reason: 'expired', pi: 'pi_x', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_x', { status: 'canceled', reason: 'expired', ref: 'RA-900102' });
    ticket('RA-900102', 'Authorized');
    down.all = true;
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900102'), 'Authorized');
    assert.equal(hubspotWrites.length, 0);
    assert.ok(reviews().some((m) => m.includes('could not be verified in Stripe')));
  });

  test('live hold not confirmed by pass A this run: the HubSpot pass verifies it itself before writing "Authorized"', async () => {
    seedBooking('RA-900106', { details: 'payment_authorized' });
    seedRow('RA-900106', { status: 'authorized', pi: 'pi_od', authorizedAt: ago(2 * HOUR_MS) });
    seedPi('pi_od', { ref: 'RA-900106' });
    ticket('RA-900106', 'Not Authorized');
    down.pi.add('pi_od'); // pass A's read fails...
    onHubspotRead = () => { down.pi.delete('pi_od'); }; // ...the HubSpot pass's own read succeeds
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900106'), 'Authorized');
    assert.equal(stripeCalls.filter(([, id]) => id === 'pi_od').length, 2, 'verified independently');
  });

  test('the HubSpot pass\'s own check finds the hold canceled: "Authorized" not written', async () => {
    seedBooking('RA-900107', { details: 'payment_authorized' });
    seedRow('RA-900107', { status: 'authorized', pi: 'pi_oc', authorizedAt: ago(2 * HOUR_MS) });
    seedPi('pi_oc', { status: 'canceled', reason: 'expired', ref: 'RA-900107' });
    ticket('RA-900107', 'Not Authorized');
    down.pi.add('pi_oc'); // pass A could not read it
    onHubspotRead = () => { down.pi.delete('pi_oc'); };
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900107'), 'Not Authorized');
    assert.equal(hubspotWrites.length, 0);
  });

  test('live hold that could not be verified: "Authorized" not written', async () => {
    seedBooking('RA-900103');
    seedRow('RA-900103', { status: 'authorized', pi: 'pi_v', authorizedAt: ago(2 * HOUR_MS) });
    seedPi('pi_v', { ref: 'RA-900103' });
    ticket('RA-900103', 'Not Authorized');
    down.pi.add('pi_v');
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900103'), 'Not Authorized');
  });

  test('pending attempt while HubSpot shows "Authorized": no change', async () => {
    seedBooking('RA-900104');
    seedRow('RA-900104', { status: 'expired', pi: 'pi_p1', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_p1', { status: 'canceled', reason: 'expired', ref: 'RA-900104' });
    seedRow('RA-900104', { status: 'pending', session: 'cs_p2', created: 5 * MIN });
    ticket('RA-900104', 'Authorized');
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900104'), 'Authorized');
  });

  test('no inference from absence: a booking that never held money keeps its HubSpot value', async () => {
    seedBooking('RA-900105');
    seedRow('RA-900105', { status: 'failed', session: 'cs_f', updated: 24 * HOUR_MS });
    ticket('RA-900105', 'Authorized');
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900105'), 'Authorized');
  });

  test('captured booking, mismatch, uncertain states, recent changes: HubSpot never touched', async () => {
    for (const [ref, status, updated] of [['RA-900110', 'captured', HOUR_MS], ['RA-900111', 'amount_mismatch', HOUR_MS], ['RA-900112', 'capture_uncertain', HOUR_MS], ['RA-900113', 'cancel_uncertain', HOUR_MS], ['RA-900114', 'expired', 2 * MIN]]) {
      seedBooking(ref);
      seedRow(ref, { status, pi: `pi_${ref}`, authorizedAt: ago(2 * 24 * HOUR_MS), updated });
      seedPi(`pi_${ref}`, { status: status === 'captured' ? 'succeeded' : 'canceled', reason: 'expired', ref });
      ticket(ref, status === 'captured' ? 'Not Authorized' : 'Authorized');
    }
    await reconciler('active').runOnce();
    assert.equal(hubspotWrites.length, 0);
  });

  test('captured booking with an earlier expired hold: HubSpot left as it is', async () => {
    seedBooking('RA-900115');
    seedRow('RA-900115', { status: 'expired', pi: 'pi_e1', authorizedAt: ago(12 * 24 * HOUR_MS), updated: 5 * 24 * HOUR_MS });
    seedPi('pi_e1', { status: 'canceled', reason: 'expired', ref: 'RA-900115' });
    seedRow('RA-900115', { status: 'captured', pi: 'pi_c2', authorizedAt: ago(3 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_c2', { status: 'succeeded', ref: 'RA-900115' });
    ticket('RA-900115', 'Authorized');
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900115'), 'Authorized', 'captured bookings are never changed');
    assert.equal(hubspotWrites.length, 0);
  });

  test('ambiguous Quote Number in HubSpot (capitalization): no change, reported', async () => {
    seedBooking('RA-900128');
    seedRow('RA-900128', { status: 'expired', pi: 'pi_amb', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_amb', { status: 'canceled', reason: 'expired', ref: 'RA-900128' });
    ticket('RA-900128', 'Authorized');
    ambiguousRefs.add('RA-900128');
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900128'), 'Authorized');
    assert.equal(hubspotWrites.length, 0);
    assert.ok(reviews().some((m) => m.includes('Quote Number RA-900128 is ambiguous')));
  });

  test('reviewer reproduction: "RA-900001" expired and "ra-900001" pending -> no "Not Authorized", reported', async () => {
    seedBooking('RA-900001');
    seedRow('RA-900001', { status: 'expired', reason: 'expired', pi: 'pi_up', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_up', { status: 'canceled', reason: 'expired', ref: 'RA-900001' });
    seedBooking('ra-900001');
    seedRow('ra-900001', { status: 'pending', session: 'cs_low', created: 5 * MIN });
    ticket('RA-900001', 'Authorized');
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900001'), 'Authorized');
    assert.equal(hubspotWrites.length, 0);
    assert.ok(reviews().some((m) => m.includes('Quote Number RA-900001 is ambiguous')));
    assert.equal(db.payment_authorizations.filter((r) => r.reference_id === 'ra-900001').length, 1, 'stored references untouched');
  });

  test('the two conflicting references in different processing batches: still review-only', async () => {
    seedBooking('RA-900001');
    seedRow('RA-900001', { status: 'expired', reason: 'expired', pi: 'pi_up2', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_up2', { status: 'canceled', reason: 'expired', ref: 'RA-900001' });
    ticket('RA-900001', 'Authorized');
    // More than one batch of bookings sorted between "RA-900001" and "ra-900001".
    for (let i = 0; i < MAX_BOOKINGS_PER_RUN + 100; i++) {
      const ref = `RA-95${String(i).padStart(4, '0')}`;
      seedRow(ref, { status: 'expired', pi: `pi_g${i}`, authorizedAt: ago(5 * 24 * HOUR_MS), updated: 2 * 24 * HOUR_MS });
      ticket(ref, 'Not Authorized');
    }
    seedRow('ra-900001', { status: 'pending', session: 'cs_low2', created: 5 * MIN });
    const rec = reconciler('active');
    for (let i = 0; i < 3; i++) await laterRun(rec, 60);
    assert.equal(ticketStatus('RA-900001'), 'Authorized');
    assert.ok(!hubspotReads.flat().includes('RA-900001'), 'never even searched');
    assert.ok(!hubspotReads.flat().includes('ra-900001'));
    assert.equal(hubspotWrites.length, 0);
  });

  test('a conflicting reference that exists only as a quote (no payment rows) also makes it review-only', async () => {
    seedBooking('RA-900002');
    seedRow('RA-900002', { status: 'expired', reason: 'expired', pi: 'pi_q2', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_q2', { status: 'canceled', reason: 'expired', ref: 'RA-900002' });
    ticket('RA-900002', 'Authorized');
    db.quotes.push({ reference_id: 'Ra-900002 ' });
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900002'), 'Authorized');
    assert.ok(reviews().some((m) => m.includes('Quote Number RA-900002 is ambiguous')));
  });

  test('unambiguous bookings next to an ambiguous pair are still corrected', async () => {
    seedBooking('RA-900003');
    seedRow('RA-900003', { status: 'expired', reason: 'expired', pi: 'pi_ok3', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_ok3', { status: 'canceled', reason: 'expired', ref: 'RA-900003' });
    ticket('RA-900003', 'Authorized');
    seedRow('RA-900004', { status: 'expired', pi: 'pi_a4', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedRow('ra-900004', { status: 'pending', created: 5 * MIN });
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900003'), 'Not Authorized');
  });

  test('multiple tickets: no change, reported', async () => {
    seedBooking('RA-900120');
    seedRow('RA-900120', { status: 'expired', pi: 'pi_m', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_m', { status: 'canceled', reason: 'expired', ref: 'RA-900120' });
    ticket('RA-900120', 'Authorized', 'T-a'); ticket('RA-900120', 'Authorized', 'T-b');
    await reconciler('active').runOnce();
    assert.equal(hubspotWrites.length, 0);
    assert.ok(reviews().some((m) => m.includes('2 HubSpot tickets have Quote Number RA-900120')));
  });

  test('a recorded-ended hold that Stripe still shows live: contradiction reported, no change', async () => {
    seedBooking('RA-900121');
    seedRow('RA-900121', { status: 'capture_failed', pi: 'pi_cf', authorizedAt: ago(3 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_cf', { status: 'requires_capture', ref: 'RA-900121' });
    ticket('RA-900121', 'Authorized');
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900121'), 'Authorized');
    assert.ok(reviews().some((m) => m.includes('recorded as "capture_failed" but Stripe shows "requires_capture"')));
  });

  test('newer authorization attempt appearing during the run: the correction is skipped', async () => {
    seedBooking('RA-900122');
    seedRow('RA-900122', { status: 'expired', pi: 'pi_n', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_n', { status: 'canceled', reason: 'expired', ref: 'RA-900122' });
    ticket('RA-900122', 'Authorized');
    onHubspotRead = () => { seedRow('RA-900122', { status: 'pending', session: 'cs_new', created: 0 }); };
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900122'), 'Authorized', 'not overwritten');
    assert.ok(logs.some(([, m]) => m.includes('payment records changed during this run')));
  });

  test('a webhook authorizes the booking between the check and the write: the correction is skipped', async () => {
    seedBooking('RA-900123');
    const old = seedRow('RA-900123', { status: 'expired', pi: 'pi_o', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_o', { status: 'canceled', reason: 'expired', ref: 'RA-900123' });
    ticket('RA-900123', 'Authorized');
    onHubspotRead = () => { beforeRead = () => { db.payment_authorizations.push({ ...old, id: nextId++, status: 'authorized', stripe_payment_intent_id: 'pi_new', updated_at: new Date().toISOString() }); }; };
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900123'), 'Authorized');
    assert.equal(hubspotWrites.length, 0);
  });

  test('a webhook expires the hold while the HubSpot pass is deciding "Authorized": the webhook\'s value stands', async () => {
    seedBooking('RA-900127', { details: 'payment_authorized' });
    seedRow('RA-900127', { status: 'authorized', pi: 'pi_w2', authorizedAt: ago(2 * HOUR_MS) });
    seedPi('pi_w2', { ref: 'RA-900127' });
    ticket('RA-900127', 'Not Authorized');
    onHubspotRead = async () => {
      pis.get('pi_w2').status = 'canceled'; pis.get('pi_w2').cancellation_reason = 'expired';
      await handlePaymentIntentCanceled(structuredClone(pis.get('pi_w2'))); // the normal webhook
    };
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900127'), 'Not Authorized', 'not overwritten with "Authorized"');
    assert.deepEqual(hubspotWrites, [['sync', 'RA-900127', 'Not Authorized']], 'only the webhook wrote');
    assert.equal(detailsStatus('RA-900127'), 'ready_for_payment');
  });

  test('HubSpot unavailable: Stripe corrections still apply, Card Hold Status untouched, reported', async () => {
    const r = expiredHoldBooking('RA-900124');
    seedBooking('RA-900125');
    seedRow('RA-900125', { status: 'expired', pi: 'pi_q', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_q', { status: 'canceled', reason: 'expired', ref: 'RA-900125' });
    ticket('RA-900125', 'Authorized');
    hubspotDown.read = true;
    await reconciler('active').runOnce();
    assert.equal(r.status, 'expired');
    assert.equal(ticketStatus('RA-900125'), 'Authorized');
    assert.ok(reviews().some((m) => m.includes('HubSpot could not be read')));
  });

  test('outside the 30-day window and not active: not checked', async () => {
    seedBooking('RA-900126');
    seedRow('RA-900126', { status: 'expired', pi: 'pi_w', authorizedAt: ago(60 * 24 * HOUR_MS), updated: 31 * 24 * HOUR_MS });
    seedPi('pi_w', { status: 'canceled', reason: 'expired', ref: 'RA-900126' });
    ticket('RA-900126', 'Authorized');
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900126'), 'Authorized');
    assert.ok(!stripeCalls.some(([, id]) => id === 'pi_w'));
  });
});

// ---------- Correction 1: bounded, fair processing ----------
describe('fair processing within the per-run limits', () => {
  test(`${MAX_ROWS_PER_RUN + 1} eligible payment rows: every one checked within two runs; a row added later is reached too`, async () => {
    for (let i = 0; i < MAX_ROWS_PER_RUN + 1; i++) {
      const ref = `RA-81${String(i).padStart(4, '0')}`;
      seedRow(ref, { status: 'authorized', pi: `pi_f${i}`, authorizedAt: ago(HOUR_MS) });
      seedPi(`pi_f${i}`, { ref });
    }
    const checkedPis = () => new Set(stripeCalls.filter(([k, id]) => k === 'pi.retrieve' && /^pi_f\d+$/.test(id)).map(([, id]) => id));
    const rec = reconciler('observe');
    const first = await rec.runOnce();
    assert.equal(first.checked, MAX_ROWS_PER_RUN, 'bounded');
    seedRow('RA-819999', { status: 'authorized', pi: 'pi_f_new', authorizedAt: ago(HOUR_MS) });
    seedPi('pi_f_new', { ref: 'RA-819999' });
    await laterRun(rec, 60);
    assert.equal(checkedPis().size, MAX_ROWS_PER_RUN + 1, 'all original rows checked within two runs');
    await laterRun(rec, 60);
    assert.ok(stripeCalls.some(([, id]) => id === 'pi_f_new'), 'the newly added row is reached');
  });

  test(`${MAX_BOOKINGS_PER_RUN + 1} eligible bookings: every one checked against HubSpot within two runs`, async () => {
    for (let i = 0; i < MAX_BOOKINGS_PER_RUN + 1; i++) {
      const ref = `RA-82${String(i).padStart(4, '0')}`;
      seedRow(ref, { status: 'expired', pi: `pi_b${i}`, authorizedAt: ago(5 * 24 * HOUR_MS), updated: 2 * 24 * HOUR_MS });
      ticket(ref, 'Not Authorized');
    }
    const rec = reconciler('observe');
    const first = await rec.runOnce();
    assert.equal(first.bookingsChecked, MAX_BOOKINGS_PER_RUN, 'bounded');
    await laterRun(rec, 60);
    assert.equal(new Set(hubspotReads.flat()).size, MAX_BOOKINGS_PER_RUN + 1);
  });

  test('a restarted process does not start from the same records every time', async () => {
    for (let i = 0; i < MAX_ROWS_PER_RUN + 50; i++) {
      seedRow(`RA-83${String(i).padStart(4, '0')}`, { status: 'authorized', pi: `pi_r${i}`, authorizedAt: ago(HOUR_MS) });
      seedPi(`pi_r${i}`, { ref: `RA-83${String(i).padStart(4, '0')}` });
    }
    const firstChecked = async () => { stripeCalls.length = 0; await reconciler('observe').runOnce(); return stripeCalls.find(([k]) => k === 'pi.retrieve')[1]; };
    const a = await firstChecked();
    clockOffset += HOUR_MS;
    const b = await firstChecked();
    assert.notEqual(a, b, 'a fresh process an hour later starts elsewhere');
  });

  test('other-mode rows never consume capacity', async () => {
    for (let i = 0; i < MAX_ROWS_PER_RUN + 50; i++) seedRow(`RA-84${String(i).padStart(4, '0')}`, { status: 'authorized', pi: `pi_t${i}`, livemode: false });
    const live = [];
    for (let i = 0; i < 5; i++) {
      const ref = `RA-85000${i}`;
      live.push(seedRow(ref, { status: 'authorized', pi: `pi_lv${i}`, authorizedAt: ago(HOUR_MS) }));
      seedPi(`pi_lv${i}`, { ref });
    }
    const summary = await reconciler('observe').runOnce();
    assert.equal(summary.checked, 5, 'all live rows checked in the first run');
    assert.equal(summary.otherMode, MAX_ROWS_PER_RUN + 50);
  });

  test('a server-side row cap cannot truncate discovery or a booking\'s payment history', async () => {
    maxRows = 7;
    for (let i = 0; i < 20; i++) {
      const ref = `RA-86${String(i).padStart(4, '0')}`;
      seedRow(ref, { status: 'authorized', pi: `pi_c${i}`, authorizedAt: ago(HOUR_MS) });
      seedPi(`pi_c${i}`, { ref });
    }
    // A booking whose 9th row (beyond the cap) is a pending attempt: it must be seen.
    for (let i = 0; i < 8; i++) {
      seedRow('RA-869999', { status: 'expired', pi: `pi_hist${i}`, authorizedAt: ago(9 * 24 * HOUR_MS), updated: 3 * 24 * HOUR_MS });
      seedPi(`pi_hist${i}`, { status: 'canceled', reason: 'expired', ref: 'RA-869999' });
    }
    seedRow('RA-869999', { status: 'pending', session: 'cs_tail', created: 5 * MIN });
    ticket('RA-869999', 'Authorized');
    const summary = await reconciler('active').runOnce();
    assert.equal(summary.checked, 21, 'all 20 authorized rows plus the pending row, despite a 7-row cap');
    assert.equal(ticketStatus('RA-869999'), 'Authorized', 'the pending attempt beyond the cap blocked the change');
    assert.equal(hubspotWrites.length, 0);
  });
});

// ---------- Correction 2: Stripe identity verification ----------
describe('Stripe identity verification', () => {
  const noChange = () => { assert.equal(writes.length, 0, 'no database change'); assert.equal(hubspotWrites.length, 0, 'no HubSpot change'); };

  test('reviewer reproduction: a canceled PaymentIntent of ANOTHER booking never yields "Not Authorized"', async () => {
    seedBooking('RA-900300');
    seedRow('RA-900300', { status: 'expired', pi: 'pi_other', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedPi('pi_other', { status: 'canceled', reason: 'expired', ref: 'RA-999999' });
    ticket('RA-900300', 'Authorized');
    await reconciler('active').runOnce();
    noChange();
    assert.ok(reviews().some((m) => m.includes('the PaymentIntent does not name this booking')));
  });

  for (const [name, setup, expectedText] of [
    ['other booking', () => seedPi('pi_id', { status: 'canceled', reason: 'expired', ref: 'RA-999999' }), 'does not name this booking'],
    ['no booking in metadata', () => seedPi('pi_id', { status: 'canceled', reason: 'expired', metadata: {} }), 'does not name this booking'],
    ['other Stripe mode', () => seedPi('pi_id', { status: 'canceled', reason: 'expired', ref: 'RA-900301', livemode: false }), 'other Stripe mode'],
    ['Stripe returns a different object', () => { seedPi('pi_swapped', { status: 'canceled', reason: 'expired', ref: 'RA-900301' }); substitute.set('pi_id', 'pi_swapped'); }, 'different PaymentIntent'],
  ]) {
    test(`authorized hold, PaymentIntent identity fails (${name}): review only`, async () => {
      seedBooking('RA-900301', { details: 'payment_authorized' });
      const r = seedRow('RA-900301', { status: 'authorized', pi: 'pi_id', authorizedAt: ago(2 * 24 * HOUR_MS) });
      setup();
      ticket('RA-900301', 'Authorized');
      await reconciler('active').runOnce();
      assert.equal(r.status, 'authorized');
      noChange();
      assert.ok(reviews().some((m) => m.includes(expectedText)), reviews().join('\n'));
    });
  }

  test('historical hold WITHOUT a PaymentIntent id is verified through its Checkout Session, never skipped', async () => {
    seedBooking('RA-900302');
    seedRow('RA-900302', { status: 'expired', pi: null, session: 'cs_hist', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedSession('cs_hist', { status: 'complete', pi: 'pi_hist', ref: 'RA-900302' });
    seedPi('pi_hist', { status: 'canceled', reason: 'expired', ref: 'RA-900302' });
    ticket('RA-900302', 'Authorized');
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900302'), 'Not Authorized');
    assert.ok(stripeCalls.some(([k, id]) => k === 'session.retrieve' && id === 'cs_hist'));
  });

  test('historical hold without a PaymentIntent id whose live hold is found via the session: blocks the change', async () => {
    seedBooking('RA-900303');
    seedRow('RA-900303', { status: 'expired', pi: null, session: 'cs_live', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedRow('RA-900303', { status: 'expired', pi: 'pi_ok2', authorizedAt: ago(5 * 24 * HOUR_MS), updated: 24 * HOUR_MS });
    seedSession('cs_live', { status: 'complete', pi: 'pi_still', ref: 'RA-900303' });
    seedPi('pi_still', { status: 'requires_capture', ref: 'RA-900303' });
    seedPi('pi_ok2', { status: 'canceled', reason: 'expired', ref: 'RA-900303' });
    ticket('RA-900303', 'Authorized');
    await reconciler('active').runOnce();
    assert.equal(ticketStatus('RA-900303'), 'Authorized');
    assert.ok(reviews().some((m) => m.includes('but Stripe shows "requires_capture"')));
  });

  for (const [name, session, row, expectedText] of [
    ['session of another booking', { status: 'complete', pi: 'pi_s1', ref: 'RA-999999' }, {}, 'does not name this booking'],
    ['session naming no booking', { status: 'complete', pi: 'pi_s1', ref: null }, {}, 'does not name this booking'],
    ['session in the other mode', { status: 'complete', pi: 'pi_s1', ref: 'RA-900304', livemode: false }, {}, 'other Stripe mode'],
    ['session with no PaymentIntent', { status: 'complete', pi: null, ref: 'RA-900304' }, {}, 'no PaymentIntent to verify'],
    ['no session id and no PaymentIntent id', null, { session: null }, 'no Stripe Checkout Session id'],
  ]) {
    test(`historical hold via Checkout Session fallback (${name}): review only`, async () => {
      seedBooking('RA-900304');
      seedRow('RA-900304', { status: 'canceled', pi: null, session: 'cs_fb', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 24 * HOUR_MS, ...row });
      if (session) seedSession('cs_fb', session);
      seedPi('pi_s1', { status: 'canceled', reason: 'expired', ref: 'RA-900304' });
      ticket('RA-900304', 'Authorized');
      await reconciler('active').runOnce();
      noChange();
      assert.ok(reviews().some((m) => m.includes(expectedText)), reviews().join('\n'));
    });
  }

  test('amount mismatch: PaymentIntent of another booking is never resolved', async () => {
    seedBooking('RA-900305');
    const r = seedRow('RA-900305', { status: 'amount_mismatch', pi: 'pi_mo' });
    seedPi('pi_mo', { status: 'canceled', reason: 'expired', ref: 'RA-999999' });
    await reconciler('active').runOnce();
    assert.equal(r.status, 'amount_mismatch');
    noChange();
  });

  test('amount mismatch without a PaymentIntent id: verified via its session; a session of another booking is refused', async () => {
    seedBooking('RA-900306');
    const r = seedRow('RA-900306', { status: 'amount_mismatch', pi: null, session: 'cs_mx' });
    seedSession('cs_mx', { status: 'complete', pi: 'pi_mx', ref: 'RA-999999' });
    seedPi('pi_mx', { status: 'canceled', reason: 'expired', ref: 'RA-900306' });
    await reconciler('active').runOnce();
    assert.equal(r.status, 'amount_mismatch');
    sessions.get('cs_mx').client_reference_id = 'RA-900306';
    await laterRun(reconciler('active'));
    assert.equal(r.status, 'expired', 'resolved once the session identity checks out');
  });

  for (const [name, session, rowPi, expectedText] of [
    ['session of another booking', { status: 'expired', ref: 'RA-999999' }, null, 'does not name this booking'],
    ['session in the other mode', { status: 'expired', ref: 'RA-900307', livemode: false }, null, 'other Stripe mode'],
    ['session naming a different PaymentIntent than the record', { status: 'complete', pi: 'pi_a1', ref: 'RA-900307' }, 'pi_b1', 'different PaymentIntents'],
  ]) {
    test(`pending checkout, Checkout Session identity fails (${name}): review only`, async () => {
      seedBooking('RA-900307');
      const r = seedRow('RA-900307', { status: 'pending', pi: rowPi, session: 'cs_p', created: 30 * HOUR_MS });
      seedSession('cs_p', session);
      seedPi('pi_a1', { ref: 'RA-900307' });
      await reconciler('active').runOnce();
      assert.equal(r.status, 'pending');
      noChange();
      assert.ok(reviews().some((m) => m.includes(expectedText)), reviews().join('\n'));
    });
  }

  test('completed-session recovery: the session\'s PaymentIntent names another booking -> not recorded', async () => {
    seedBooking('RA-900308');
    const r = seedRow('RA-900308', { status: 'pending', session: 'cs_rc', created: 30 * MIN });
    seedSession('cs_rc', { status: 'complete', pi: 'pi_rc', ref: 'RA-900308' });
    seedPi('pi_rc', { ref: 'RA-999999' });
    await reconciler('active').runOnce();
    assert.equal(r.status, 'pending');
    noChange();
    assert.ok(reviews().some((m) => m.includes('the PaymentIntent does not name this booking')));
  });

  test('observe mode applies the same identity checks: no "would" line for an unverifiable object', async () => {
    seedBooking('RA-900309', { details: 'payment_authorized' });
    seedRow('RA-900309', { status: 'authorized', pi: 'pi_ob', authorizedAt: ago(2 * 24 * HOUR_MS) });
    seedPi('pi_ob', { status: 'canceled', reason: 'expired', ref: 'RA-999999' });
    await reconciler('observe').runOnce();
    assert.deepEqual(wouldCorrect(), []);
    assert.ok(reviews().some((m) => m.includes('does not name this booking')));
  });
});

// ---------- Correction 3: HubSpot writes only through the HubSpot pass ----------
describe('HubSpot write protection', () => {
  test('normal webhook behaviour is unchanged: the handler unlocks the booking and writes HubSpot itself', async () => {
    seedBooking('RA-900400', { details: 'payment_authorized' });
    seedRow('RA-900400', { status: 'authorized', pi: 'pi_wh', authorizedAt: ago(8 * 24 * HOUR_MS) });
    seedPi('pi_wh', { status: 'canceled', reason: 'expired', ref: 'RA-900400' });
    ticket('RA-900400', 'Authorized');
    assert.equal(await handlePaymentIntentCanceled(structuredClone(pis.get('pi_wh'))), 'expired');
    assert.deepEqual(syncWrites(), [['sync', 'RA-900400', 'Not Authorized']]);
    assert.equal(detailsStatus('RA-900400'), 'ready_for_payment');
  });

  test('reconciliation never unlocks a booking over another live authorization', async () => {
    seedBooking('RA-900401', { details: 'payment_authorized' });
    const stale = seedRow('RA-900401', { status: 'authorized', pi: 'pi_stale', authorizedAt: ago(8 * 24 * HOUR_MS) });
    seedPi('pi_stale', { status: 'canceled', reason: 'expired', ref: 'RA-900401' });
    seedRow('RA-900401', { status: 'authorized', pi: 'pi_newer', authorizedAt: ago(HOUR_MS) });
    seedPi('pi_newer', { ref: 'RA-900401' });
    ticket('RA-900401', 'Authorized');
    const rec = reconciler('active');
    await rec.runOnce();
    assert.equal(stale.status, 'expired');
    assert.equal(detailsStatus('RA-900401'), 'payment_authorized', 'still locked for the newer authorization');
    await laterRun(rec);
    assert.equal(ticketStatus('RA-900401'), 'Authorized', 'HubSpot keeps "Authorized"');
    assert.equal(hubspotWrites.length, 0);
  });

  test('a row that becomes capture_failed while reconciliation reads Stripe is left to the normal flow', async () => {
    seedBooking('RA-900402', { details: 'payment_authorized' });
    const r = seedRow('RA-900402', { status: 'authorized', pi: 'pi_cfr', authorizedAt: ago(8 * 24 * HOUR_MS) });
    seedPi('pi_cfr', { status: 'canceled', reason: 'expired', ref: 'RA-900402' });
    ticket('RA-900402', 'Authorized');
    beforePiRetrieve = () => { r.status = 'capture_failed'; r.updated_at = new Date().toISOString(); }; // as the capture flow writes it
    await reconciler('active').runOnce();
    assert.equal(r.status, 'capture_failed');
    assert.equal(detailsStatus('RA-900402'), 'payment_authorized');
    assert.equal(hubspotWrites.length, 0);
  });

  test('observe mode predicts exactly the corrections active mode applies', async () => {
    const build = () => {
      expiredHoldBooking('RA-900410');
      seedBooking('RA-900411');
      seedRow('RA-900411', { status: 'pending', session: 'cs_o1', created: 26 * HOUR_MS });
      seedSession('cs_o1', { status: 'expired', ref: 'RA-900411' });
      seedBooking('RA-900412');
      seedRow('RA-900412', { status: 'pending', session: 'cs_o2', created: 20 * MIN });
      seedSession('cs_o2', { status: 'complete', pi: 'pi_o2', ref: 'RA-900412' });
      seedPi('pi_o2', { ref: 'RA-900412' });
      seedBooking('RA-900413', { silverToRa: 60, pkg: 'silver' });
      seedRow('RA-900413', { status: 'pending', session: 'cs_o3', created: 20 * MIN, amount: 5181, pkg: 'silver' });
      seedSession('cs_o3', { status: 'complete', pi: 'pi_o3', ref: 'RA-900413' });
      seedPi('pi_o3', { amount: 5181, ref: 'RA-900413' });
      seedBooking('RA-900414');
      seedRow('RA-900414', { status: 'amount_mismatch', pi: 'pi_o4' });
      seedPi('pi_o4', { status: 'canceled', reason: 'expired', ref: 'RA-900414' });
      seedBooking('RA-900415');
      seedRow('RA-900415', { status: 'canceled', reason: 'expired', pi: 'pi_o5', authorizedAt: ago(9 * 24 * HOUR_MS), updated: 3 * 24 * HOUR_MS });
      seedPi('pi_o5', { status: 'canceled', reason: 'expired', ref: 'RA-900415' });
      ticket('RA-900415', 'Authorized');
      seedBooking('RA-900416', { details: 'payment_authorized' });
      seedRow('RA-900416', { status: 'authorized', pi: 'pi_o6', authorizedAt: ago(3 * HOUR_MS) });
      seedPi('pi_o6', { ref: 'RA-900416' });
      ticket('RA-900416', 'Not Authorized');
      seedBooking('RA-900417');
      seedRow('RA-900417', { status: 'authorized', pi: 'pi_o7' });
      seedPi('pi_o7', { status: 'canceled', reason: 'expired', ref: 'RA-999999' }); // identity fails: nothing
    };
    // observe: "observe: would <description>."   active: "corrected: <description> (<outcome>)."
    const predictedOf = (lines) => lines.map((m) => m.split('observe: would ')[1].replace(/\.$/, '')).sort();
    const appliedOf = (lines) => lines.map((m) => m.split('corrected: ')[1].replace(/ \([^()]*\)\.$/, '')).sort();
    nextId = 1; // same row ids in both runs, so the descriptions are comparable
    build();
    await reconciler('observe').runOnce();
    const predicted = predictedOf(wouldCorrect());
    assert.equal(businessWrites(), 0);
    // Same fixtures, fresh state, active mode.
    for (const t of Object.keys(db)) db[t].length = 0;
    pis.clear(); sessions.clear(); charges.clear(); tickets.length = 0; logs.length = 0;
    nextId = 1;
    build();
    await reconciler('active').runOnce();
    const applied = appliedOf(logs.filter(([, m]) => m.includes('corrected: ')).map(([, m]) => m));
    assert.deepEqual(applied, predicted);
    assert.equal(predicted.length, 7);
  });
});

// ---------- safety across everything ----------
describe('reconciliation safety', () => {
  test('readOnlyStripe exposes reads only; every financial or write action throws', async () => {
    const ro = readOnlyStripe(fakeStripe);
    seedPi('pi_ro', { ref: 'RA-1' });
    assert.equal((await ro.paymentIntents.retrieve('pi_ro')).id, 'pi_ro');
    for (const fn of [ro.paymentIntents.capture, ro.paymentIntents.cancel, ro.paymentIntents.confirm, ro.paymentIntents.create, ro.paymentIntents.update, ro.paymentIntents.incrementAuthorization, ro.checkout.sessions.create, ro.checkout.sessions.expire]) {
      await assert.rejects(fn('x'), /read-only/);
    }
    assert.equal(ro.refunds, undefined);
    assert.deepEqual(violations, []);
  });

  test('repeated runs over a mixed set of bookings: corrections converge, then nothing changes', async () => {
    expiredHoldBooking('RA-900200');
    seedBooking('RA-900201');
    seedRow('RA-900201', { status: 'pending', session: 'cs_x', created: 26 * HOUR_MS });
    seedSession('cs_x', { status: 'expired', ref: 'RA-900201' });
    seedBooking('RA-900202');
    seedRow('RA-900202', { status: 'pending', session: 'cs_y', created: 30 * MIN });
    seedSession('cs_y', { status: 'complete', pi: 'pi_y', ref: 'RA-900202' });
    seedPi('pi_y', { ref: 'RA-900202' });
    ticket('RA-900202', 'Not Authorized');
    const rec = reconciler('active');
    await rec.runOnce();
    await laterRun(rec, 60); // HubSpot pass after the settle window
    assert.equal(ticketStatus('RA-900200'), 'Not Authorized');
    assert.equal(ticketStatus('RA-900202'), 'Authorized');
    const snapshot = JSON.stringify({ rows: db.payment_authorizations, tickets, details: db.booking_details });
    const counts = [writes.length, hubspotWrites.length];
    for (let i = 0; i < 3; i++) await laterRun(rec, 60);
    assert.equal(JSON.stringify({ rows: db.payment_authorizations, tickets, details: db.booking_details }), snapshot);
    assert.deepEqual([writes.length, hubspotWrites.length], counts);
    assert.deepEqual(violations, []);
  });

  test('review items are logged at most once a day', async () => {
    seedBooking('RA-900210');
    seedRow('RA-900210', { status: 'cancel_uncertain' });
    const rec = reconciler('active');
    await rec.runOnce(); await rec.runOnce();
    assert.equal(reviews().filter((m) => m.includes('RA-900210')).length, 1);
  });

  test('nothing in the run touches pipeline stage, tracking, Booking Confirmed or shipments', async () => {
    expiredHoldBooking('RA-900220');
    const rec = reconciler('active');
    await rec.runOnce();
    await laterRun(rec);
    const tables = new Set(writes.map(([t]) => t));
    assert.ok([...tables].every((t) => ['payment_authorizations', 'booking_details'].includes(t)), [...tables].join());
    assert.ok(!writes.some(([t, , p]) => t === 'booking_details' && p && Object.keys(p).some((k) => k !== 'status' && k !== 'updated_at')));
    assert.ok(hubspotWrites.every(([, , s]) => ['Authorized', 'Not Authorized'].includes(s)), 'only Card Hold Status values');
    assert.deepEqual(syncWrites(), [], 'no HubSpot write outside the HubSpot pass');
  });
});
