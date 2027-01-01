// Booking experience (Release 2), through the real routes: "I am the contact"
// filled in on the server from the quote (the page only ever sees a masked
// version), masked resume data, pickup/delivery step analytics, Stripe
// Checkout wording without email prefill, and the confirmation's shipment
// milestone.
// In-memory database; reCAPTCHA, Stripe, HubSpot and email are stubbed;
// nothing external is contacted. Synthetic data only.
import { test, describe, mock, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createMemorySupabase } from './helpers/memorySupabase.js';
import { cancellationHubspotStubs } from './helpers/cancellationFakes.js';

process.env.HUBSPOT_SYNC_WEBHOOK_SECRET = 'sync-secret-test-only';
process.env.BOOKING_LINK_SECRET = 'booking-link-secret-test-only';
process.env.RECAPTCHA_SECRET_KEY = 'recaptcha-test-only';
delete process.env.JOURNEY_ANALYTICS_DISABLED;

// upsert_booking_details(): records what the server saved and answers "ready for payment".
const saves = [];
const rpc = (name, args, tables) => {
  if (name !== 'upsert_booking_details') return { data: null, error: { message: `rpc ${name} not available` } };
  saves.push(args);
  const row = {
    reference_id: args.p_reference_id, status: 'ready_for_payment', pending_customer_confirmation: false, revision: saves.length,
    pickup_address: args.p_pickup_address, pickup_unit: args.p_pickup_unit, pickup_city: args.p_pickup_city, pickup_state: args.p_pickup_state, pickup_zip: args.p_pickup_zip,
    pickup_contact_name: args.p_pickup_contact_name, pickup_contact_phone: args.p_pickup_contact_phone,
    delivery_address: args.p_delivery_address, delivery_unit: args.p_delivery_unit, delivery_city: args.p_delivery_city, delivery_state: args.p_delivery_state, delivery_zip: args.p_delivery_zip,
    delivery_contact_name: args.p_delivery_contact_name, delivery_contact_phone: args.p_delivery_contact_phone,
    vehicle_available_date: args.p_vehicle_available_date, special_instructions: args.p_special_instructions,
  };
  const list = tables.booking_details || (tables.booking_details = []);
  const i = list.findIndex((r) => r.reference_id === row.reference_id);
  if (i >= 0) list[i] = row; else list.push(row);
  return { data: [{ out_status: 'ready_for_payment', out_material_change_detected: false, out_previous_status: null, out_just_entered_review: false, out_locked: false, out_pending_customer_confirmation: false, out_revision: saves.length }], error: null };
};
const db = createMemorySupabase({ unique: { booking_selections: [['reference_id']], quotes: [['reference_id']], journey_events: [['dedupe_key']] }, rpc });
let nextRef = 700000;
const realFrom = db.client.from;
db.client.from = (table) => {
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
const openSessions = new Map();
const fakeStripe = {
  checkout: { sessions: {
    async create(params) {
      sessions.push(params);
      const s = { id: `cs_test_${sessions.length}`, url: `https://checkout.invalid/${sessions.length}`, payment_intent: null, livemode: false, status: 'open' };
      openSessions.set(s.id, s);
      return s;
    },
    async expire(id) { const s = openSessions.get(id); if (s) s.status = 'expired'; return {}; },
    async retrieve(id) { return openSessions.get(id) || {}; },
  } },
  paymentIntents: { async retrieve() { return {}; } },
};
const realStripeClient = await import('../utils/stripeClient.js?real-for-booking-experience');
mock.module('../supabaseClient.js', { exports: { default: db.client } });
mock.module('../utils/stripeClient.js', { exports: { getStripeClient: () => fakeStripe, getStripeEnvironment: () => 'test', isAmbiguousStripeError: realStripeClient.isAmbiguousStripeError, validateStripeKeyEnvironment: realStripeClient.validateStripeKeyEnvironment } });
mock.module('../utils/hubspotTickets.js', { exports: { finalizeCaptureOutcome: hs, syncCardHoldStatusToHubspot: hs, resolveTicketId: hs, getLatestTrackingStatusFromHubspot: hs, syncBookingDetailsToHubspot: hs, syncSelectedPackageToHubspot: hs, selectLatestPropertyHistoryEntry: () => null, formatPoc: () => '', toHubspotDateMillis: () => null, ...cancellationHubspotStubs(hs) } });
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: hs } });
mock.module('../notifications/adminAlerts.js', { exports: { sendRouteChangeReviewAlert: hs, sendNewBusinessInquiryAlert: hs, sendBusinessInquiryConfirmationEmail: hs } });

const { default: shipmentsRouter } = await import('../routes/shipmentsRouter.js');
const { default: hubspotSyncRouter } = await import('../routes/hubspotSyncRouter.js');
const { default: bookingRouter, CHECKOUT_AUTHORIZATION_MESSAGE, milestoneFromTrackingStatus } = await import('../routes/bookingRouter.js');
const { flushJourneyEvents } = await import('../utils/journeyEvents.js');
const { generateBookingToken } = await import('../utils/bookingLinks.js');
const { bookingTokenLimiter, bookingEmailLookupLimiter } = await import('../middleware/rateLimit.js');

const app = express();
app.use(express.json());
app.use('/api', shipmentsRouter);
app.use('/api/integrations', hubspotSyncRouter);
app.use('/book', bookingRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); globalThis.fetch = realFetch; });

const post = async (path, body, headers = {}) => {
  const r = await realFetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const FORM = {
  firstName: 'Chris', lastName: 'Rivera', customerEmail: 'chris@example.com', customerPhone: '(404) 555-0142',
  pickupCity: 'Atlanta', pickupState: 'GA', deliveryCity: 'Orlando', deliveryState: 'FL', vehicleYear: '2021', vehicleMake: 'Honda', vehicleModel: 'CR-V',
  runningCondition: 'Running', transportType: 'Open', preferredPickupWindow: 'asap_1_3', vehicleHeightMod: 'No', captchaToken: 'captcha',
};
const FULL = { gold_package__total_price: '1096.19', silver_package__total_price: '812.45', silver_package__paid_to_ra: '103.61', silver_package__paid_to_carrier: '708.84' };
let clock = Date.parse('2026-12-31T10:00:00Z');
const sync = (ref) => post('/api/integrations/hubspot-pricing', { quote_number: ref, hs_lastmodifieddate: new Date((clock += 60000)).toISOString(), cd_pricing_status: 'Approved', ...FULL }, { 'X-Webhook-Secret': 'sync-secret-test-only' });
const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
const DETAILS = {
  pickupAddress: '1200 Peachtree St NE', pickupUnit: null, pickupCity: 'Atlanta', pickupState: 'GA', pickupZip: '30309',
  deliveryAddress: '455 N Orange Ave', deliveryUnit: null, deliveryCity: 'Orlando', deliveryState: 'FL', deliveryZip: '32801',
  vehicleAvailableDate: future, specialInstructions: null, termsVersion: '2.0', termsAccepted: true,
};

async function bookableQuote(form = FORM) {
  const { body } = await post('/api/quotes', form);
  await sync(body.referenceId);
  const token = generateBookingToken(body.referenceId);
  return { ref: body.referenceId, token };
}

beforeEach(() => {
  db.reset();
  saves.length = 0;
  sessions.length = 0;
  openSessions.clear();
  for (const l of [bookingTokenLimiter, bookingEmailLookupLimiter]) l.reset();
});

describe('"I am the contact": server-side reuse, masked on the page', () => {
  test('the booking page receives only a masked contact, never the full name or phone', async () => {
    const { token } = await bookableQuote();
    const r = await post('/book/api/lookup-by-token', { token, package: 'silver', src: 'web' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.contactOnFile, { name: 'Chris R.', phone: '(•••) •••-0142' });
    const text = JSON.stringify(r.body);
    for (const leak of ['Rivera', '555-0142', '4045550142', '(404) 555-0142', 'chris@example.com']) assert.equal(text.includes(leak), false, leak);
  });

  test('no usable contact on file (invalid phone): no option offered, and a self request is refused with a field', async () => {
    const { token } = await bookableQuote({ ...FORM, customerPhone: '5550100123' });
    const r = await post('/book/api/lookup-by-token', { token, package: 'silver' });
    assert.equal(r.body.contactOnFile, null);
    await post('/book/api/confirm-by-token', { token, package: 'silver' });
    const s = await post('/book/api/submit-details-by-token', { token, ...DETAILS, pickupContactSelf: true, deliveryContactName: 'Dana Example', deliveryContactPhone: '4045550188' });
    assert.equal(s.status, 400);
    assert.equal(s.body.field, 'pickupContactName');
    assert.equal(saves.length, 0);
  });

  test('the server fills in the customer\'s own name and phone; a typed contact is saved as typed', async () => {
    const { token } = await bookableQuote();
    await post('/book/api/confirm-by-token', { token, package: 'silver' });
    const s = await post('/book/api/submit-details-by-token', { token, ...DETAILS, pickupContactSelf: true, pickupContactName: '', pickupContactPhone: '', deliveryContactName: 'Dana Example', deliveryContactPhone: '4045550188' });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.readyForPayment, true);
    assert.equal(saves[0].p_pickup_contact_name, 'Chris Rivera');
    assert.equal(saves[0].p_pickup_contact_phone, '(404) 555-0142');
    assert.equal(saves[0].p_delivery_contact_name, 'Dana Example');
    assert.equal(saves[0].p_delivery_address, '455 N Orange Ave');
  });

  test('a contact value sent by the browser never overrides "I am the contact"', async () => {
    const { token } = await bookableQuote();
    await post('/book/api/confirm-by-token', { token, package: 'gold' });
    await post('/book/api/submit-details-by-token', { token, ...DETAILS, pickupContactSelf: true, pickupContactName: 'Someone Else', pickupContactPhone: '2125550199', deliveryContactSelf: true });
    assert.equal(saves[0].p_pickup_contact_name, 'Chris Rivera');
    assert.equal(saves[0].p_delivery_contact_name, 'Chris Rivera');
    assert.equal(saves[0].p_delivery_contact_phone, '(404) 555-0142');
  });

  test('resume data masks the customer\'s own contact as a flag; other contacts are returned as saved', async () => {
    const { token } = await bookableQuote();
    await post('/book/api/confirm-by-token', { token, package: 'silver' });
    await post('/book/api/submit-details-by-token', { token, ...DETAILS, pickupContactSelf: true, deliveryContactName: 'Dana Example', deliveryContactPhone: '4045550188' });
    const r = await post('/book/api/booking-details-by-token', { token });
    assert.equal(r.body.details.pickup_contact_self, true);
    assert.equal(r.body.details.pickup_contact_name, null);
    assert.equal(r.body.details.pickup_contact_phone, null);
    assert.equal(r.body.details.delivery_contact_self, false);
    assert.equal(r.body.details.delivery_contact_name, 'Dana Example');
    assert.equal(JSON.stringify(r.body).includes('Rivera'), false);
  });
});

describe('pickup and delivery step analytics', () => {
  test('each step recorded once per quote, with package and channel, and nothing personal', async () => {
    const { token } = await bookableQuote();
    for (let i = 0; i < 3; i++) assert.equal((await post('/book/api/booking-step-by-token', { token, step: 'pickup', package: 'silver', src: 'web' })).status, 204);
    await post('/book/api/booking-step-by-token', { token, step: 'delivery', package: 'silver', src: 'web' });
    await flushJourneyEvents();
    const rows = db.rows('journey_events').filter((e) => e.event.startsWith('booking_') && e.event.endsWith('_started'));
    assert.deepEqual(rows.map((e) => [e.event, e.package, e.channel, JSON.stringify(e.detail)]).sort(), [
      ['booking_delivery_started', 'silver', 'web', '{}'],
      ['booking_pickup_started', 'silver', 'web', '{}'],
    ]);
  });

  test('refused without a valid booking link or with an unknown step; nothing recorded', async () => {
    const { token } = await bookableQuote();
    assert.equal((await post('/book/api/booking-step-by-token', { token: 'bad.token', step: 'pickup' })).status, 401);
    assert.equal((await post('/book/api/booking-step-by-token', { token, step: 'payment' })).status, 400);
    await flushJourneyEvents();
    assert.equal(db.rows('journey_events').filter((e) => e.event.endsWith('_started')).length, 0);
  });
});

describe('Stripe Checkout', () => {
  async function readyBooking(pkg = 'silver') {
    const q = await bookableQuote();
    await post('/book/api/confirm-by-token', { token: q.token, package: pkg });
    await post('/book/api/submit-details-by-token', { token: q.token, ...DETAILS, pickupContactSelf: true, deliveryContactSelf: true });
    return q;
  }

  test('hosted Checkout with a Book button and authorization wording; no customer email prefill; manual capture unchanged', async () => {
    const { token } = await readyBooking();
    const r = await post('/book/api/create-checkout-session-by-token', { token, src: 'web' });
    assert.equal(r.status, 200);
    const [p] = sessions;
    assert.equal(p.submit_type, 'book');
    assert.deepEqual(p.custom_text, { submit: { message: CHECKOUT_AUTHORIZATION_MESSAGE } });
    assert.match(CHECKOUT_AUTHORIZATION_MESSAGE, /authorized for this amount, not charged/);
    assert.equal(p.customer_email, undefined);
    assert.equal(p.customer, undefined);
    assert.equal(p.payment_intent_data.capture_method, 'manual');
    assert.equal(p.line_items[0].price_data.unit_amount, 10361);
    assert.equal(p.mode, 'payment');
  });

});

describe('confirmation milestone', () => {
  test('tracking statuses map to coarse milestones only', () => {
    assert.equal(milestoneFromTrackingStatus('Carrier Assigned'), 'carrier_assigned');
    assert.equal(milestoneFromTrackingStatus('Driver Assigned'), 'carrier_assigned');
    assert.equal(milestoneFromTrackingStatus('In Transit'), 'in_transit');
    assert.equal(milestoneFromTrackingStatus('Delivered'), 'delivered');
    assert.equal(milestoneFromTrackingStatus('Cancelled'), 'canceled');
    for (const s of ['Pending Booking', 'Quoted', 'Preparing for Carrier Assignment', null, '', 'Unknown']) assert.equal(milestoneFromTrackingStatus(s), null, String(s));
  });

  test('payment status reports the milestone only once a card hold exists', async () => {
    const { ref, token } = await bookableQuote();
    db.rows('quotes').find((q) => q.reference_id === ref).website_tracking_status = 'Carrier Assigned';
    db.rows('payment_authorizations').push({ reference_id: ref, status: 'pending', package: 'silver', amount_cents: 10361, created_at: '2026-12-31T10:00:00Z' });
    assert.equal((await post('/book/api/payment-status-by-token', { token })).body.milestone, null);
    db.rows('payment_authorizations').push({ reference_id: ref, status: 'authorized', package: 'silver', amount_cents: 10361, authorized_at: '2026-12-31T10:05:00Z', created_at: '2026-12-31T10:05:00Z' });
    const r = await post('/book/api/payment-status-by-token', { token });
    assert.equal(r.body.authorization.status, 'authorized');
    assert.equal(r.body.milestone, 'carrier_assigned');
    db.rows('shipments').push({ reference_id: ref, status: 'In Transit' });
    assert.equal((await post('/book/api/payment-status-by-token', { token })).body.milestone, 'in_transit');
  });
});
