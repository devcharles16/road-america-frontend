// Booking scenarios through the REAL routes (pricing sync → booking lookup → checkout → webhook),
// with no broker-fee fields (this release: staff calculate the broker cancellation fee manually).
// In-memory database, simulated Stripe Checkout, recorded HubSpot calls. Nothing external is
// contacted; no Checkout Session, hold or charge is created anywhere.
import { test, describe, mock, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { makeRpc, cancellationHubspotStubs } from './helpers/cancellationFakes.js';

process.env.HUBSPOT_SYNC_WEBHOOK_SECRET = 'sync-secret-test-only';
process.env.BOOKING_LINK_SECRET = 'booking-link-secret-test-only';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_only';

const db = { quotes: [], booking_selections: [], booking_details: [], payment_authorizations: [], shipments: [], booking_cancellations: [] };
let nextId = 1;
function from(table) {
  const st = { op: null, filters: [], payload: null, returning: false, single: false, order: null };
  const exec = () => {
    const rows = db[table];
    const matched = rows.filter((r) => st.filters.every((f) => f(r)));
    if (st.op === 'insert') { const row = { id: nextId++, created_at: new Date(Date.now() + nextId).toISOString(), ...st.payload }; rows.push(row); return { data: null, error: null }; }
    if (st.op === 'update') { matched.forEach((r) => Object.assign(r, st.payload)); return { data: st.returning ? matched.map((r) => ({ ...r })) : null, error: null }; }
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

const sessions = [];
const pis = new Map();
const fakeStripe = {
  checkout: {
    sessions: {
      async create(params, opts) { const s = { id: `cs_${sessions.length + 1}`, url: `https://checkout.invalid/${sessions.length + 1}`, payment_intent: null, livemode: false, params, opts }; sessions.push(s); return s; },
      async expire() { return {}; },
    },
  },
  paymentIntents: { async retrieve(id) { return { ...pis.get(id) }; }, async cancel() { return {}; } },
  webhooks: { constructEvent: (b) => JSON.parse(b.toString()) },
};
const hs = async () => null;

const realStripeClient = await import('../utils/stripeClient.js?real-for-tests');
mock.module('../supabaseClient.js', { exports: { default: { from, rpc: makeRpc(db) } } });
mock.module('../utils/stripeClient.js', { exports: { getStripeClient: () => fakeStripe, getStripeEnvironment: () => 'test', isAmbiguousStripeError: realStripeClient.isAmbiguousStripeError, validateStripeKeyEnvironment: realStripeClient.validateStripeKeyEnvironment } });
mock.module('../utils/hubspotTickets.js', { exports: { finalizeCaptureOutcome: hs, syncCardHoldStatusToHubspot: hs, resolveTicketId: hs, getLatestTrackingStatusFromHubspot: hs, syncBookingDetailsToHubspot: hs, syncSelectedPackageToHubspot: hs, selectLatestPropertyHistoryEntry: () => null, formatPoc: () => '', toHubspotDateMillis: () => null, ...cancellationHubspotStubs(hs) } });
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: hs } });
mock.module('../notifications/adminAlerts.js', { exports: { sendRouteChangeReviewAlert: hs } });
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

const REF = 'RA-100300';
let syncClock = Date.parse('2026-11-30T10:00:00Z');
const post = async (path, body, headers = {}) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const sync = (fields) => post('/api/integrations/hubspot-pricing', {
  quote_number: REF, hs_lastmodifieddate: new Date((syncClock += 60000)).toISOString(), cd_pricing_status: 'Approved',
  gold_package__total_price: '1850', silver_package__total_price: '1650', silver_package__paid_to_ra: '420', silver_package__paid_to_carrier: '1230',
  ...fields,
}, { 'X-Webhook-Secret': process.env.HUBSPOT_SYNC_WEBHOOK_SECRET });
const quoteRow = () => db.quotes.find((q) => q.reference_id === REF);
const token = generateBookingToken(REF);

beforeEach(() => {
  for (const t of Object.keys(db)) db[t].length = 0;
  sessions.length = 0; pis.clear();
  db.quotes.push({ id: 1, reference_id: REF, customer_email: 'test@example.com', pickup_state: 'GA', delivery_state: 'FL', pricing_synced_at: null, pricing_status: null });
});
function readyToPay(pkg) {
  db.booking_selections.push({ reference_id: REF, package: pkg });
  db.booking_details.push({ reference_id: REF, status: 'ready_for_payment', pending_customer_confirmation: false });
}

describe('booking works with the existing pricing fields only (real routes)', () => {
  test('Approved pricing with the existing four fields makes the quote bookable', async () => {
    const r = await sync({});
    assert.equal(r.status, 200);
    assert.equal(quoteRow().pricing_status, 'approved');
    assert.equal(quoteRow().gold_broker_fee, undefined, 'no broker-fee column written');
  });

  test('booking page data has no broker-fee amount (never shown as zero or estimated)', async () => {
    await sync({});
    const gold = await post('/book/api/lookup-by-token', { token, package: 'gold' });
    assert.equal(gold.body.fee, 1850); assert.equal(gold.body.carrier, 0); assert.ok(!('brokerFee' in gold.body));
    const silver = await post('/book/api/lookup-by-token', { token, package: 'silver' });
    assert.equal(silver.body.fee, 420); assert.equal(silver.body.carrier, 1230); assert.ok(!('brokerFee' in silver.body));
  });

  test('checkout authorizes the existing amount with no broker-fee field', async () => {
    await sync({});
    readyToPay('gold');
    const r = await post('/book/api/create-checkout-session-by-token', { token });
    assert.equal(r.status, 200);
    assert.equal(db.payment_authorizations[0].amount_cents, 185000);
    assert.ok(!('broker_fee_cents' in db.payment_authorizations[0]));
  });
});

// ---------- renewal after an expired authorization ----------
const webhook = (type, object) => fetch(base + '/api/stripe/webhook', {
  method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': 'simulated' },
  body: JSON.stringify({ id: 'evt_' + Math.random(), livemode: false, type, data: { object } }),
});
async function authorizeLatestSession(piId) {
  const session = sessions.at(-1);
  pis.set(piId, { id: piId, status: 'requires_capture', amount: session.params.line_items[0].price_data.unit_amount, metadata: { reference_id: REF } });
  await webhook('checkout.session.completed', { id: session.id, client_reference_id: REF, payment_intent: piId, metadata: { reference_id: REF } });
}
async function holdEnds(piId, reason) {
  pis.get(piId).status = 'canceled'; pis.get(piId).cancellation_reason = reason;
  await webhook('payment_intent.canceled', { ...pis.get(piId) });
}
const auths = () => db.payment_authorizations;

describe('renewal protections (real checkout + webhook routes)', () => {
  test('Gold: hold expires, pricing later rises → page, checkout and webhook keep the accepted amount', async () => {
    await sync({});
    readyToPay('gold');
    await post('/book/api/create-checkout-session-by-token', { token });
    await authorizeLatestSession('pi_a');
    await holdEnds('pi_a', 'automatic');
    assert.equal(auths()[0].status, 'expired');
    await sync({ gold_package__total_price: '1990' });
    const look = await post('/book/api/lookup-by-token', { token, package: 'gold' });
    assert.equal(look.body.fee, 1850); assert.equal(look.body.renewal.amountChanged, false);
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token })).status, 200);
    assert.equal(auths()[1].amount_cents, 185000);
    await authorizeLatestSession('pi_b');
    assert.equal(auths()[1].status, 'authorized');
  });

  test('Gold: staff release WITHOUT an approved revision keeps the accepted price', async () => {
    await sync({});
    readyToPay('gold');
    await post('/book/api/create-checkout-session-by-token', { token });
    await authorizeLatestSession('pi_c');
    await holdEnds('pi_c', 'requested_by_customer');
    await sync({ gold_package__total_price: '1990' });
    assert.equal((await post('/book/api/lookup-by-token', { token, package: 'gold' })).body.fee, 1850);
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token })).status, 200);
    assert.equal(auths()[1].amount_cents, 185000);
    await authorizeLatestSession('pi_d');
    assert.equal(auths()[1].status, 'authorized');
  });

  test('Gold: current pricing only after the customer confirms a revised booking, then acknowledged at checkout', async () => {
    await sync({});
    readyToPay('gold');
    await post('/book/api/create-checkout-session-by-token', { token });
    await authorizeLatestSession('pi_g');
    await holdEnds('pi_g', 'requested_by_customer');
    await sync({ gold_package__total_price: '1990' });
    db.booking_details[0].pending_customer_confirmation = true;
    let look = await post('/book/api/lookup-by-token', { token, package: 'gold' });
    assert.equal(look.body.fee, 1990); assert.equal(look.body.renewal.revision, 'pending');
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token })).status, 409);
    Object.assign(db.booking_details[0], { pending_customer_confirmation: false, customer_confirmed_at: new Date(Date.now() + 60000).toISOString() });
    look = await post('/book/api/lookup-by-token', { token, package: 'gold' });
    assert.equal(look.body.renewal.revision, 'accepted'); assert.equal(look.body.renewal.previousAmount, 1850); assert.equal(look.body.renewal.amountChanged, true);
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token })).status, 409);
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token, acceptedAmountCents: 199000 })).status, 200);
    assert.equal(auths()[1].amount_cents, 199000);
    await authorizeLatestSession('pi_h');
    assert.equal(auths()[1].status, 'authorized');
  });

  test('Silver self-service renewal: changed amount and carrier balance shown; accepted at checkout', async () => {
    await sync({});
    readyToPay('silver');
    await post('/book/api/create-checkout-session-by-token', { token });
    await authorizeLatestSession('pi_e');
    await holdEnds('pi_e', 'automatic');
    await sync({ silver_package__paid_to_ra: '440', silver_package__paid_to_carrier: '1250', silver_package__total_price: '1690' });
    const look = await post('/book/api/lookup-by-token', { token, package: 'silver' });
    assert.equal(look.body.fee, 440); assert.equal(look.body.carrier, 1250);
    assert.equal(look.body.renewal.previousAmount, 420); assert.equal(look.body.renewal.amountChanged, true);
    const refused = await post('/book/api/create-checkout-session-by-token', { token });
    assert.equal(refused.status, 409); assert.equal(refused.body.amountChanged, true);
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token, acceptedAmountCents: 43000 })).status, 409);
    assert.equal((await post('/book/api/create-checkout-session-by-token', { token, acceptedAmountCents: 44000 })).status, 200);
    assert.equal(auths()[1].amount_cents, 44000);
    await authorizeLatestSession('pi_f');
    assert.equal(auths()[1].status, 'authorized');
  });
});
