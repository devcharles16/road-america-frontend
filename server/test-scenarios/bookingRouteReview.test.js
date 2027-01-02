// Booking details review, end to end: customer submits booking details → the review decides →
// an administrator resolves it → Silver payment authorization becomes available.
//
// The booking_details functions run in REAL Postgres (PGlite, in-process) from the shipped SQL:
// booking_details_setup.sql, then booking_review_audit_fields.sql. The Express routes are
// the real ones (customer booking routes and the admin resolve route). Stripe is simulated (no
// Checkout Session, hold or charge is created anywhere), HubSpot and email calls are recorded
// no-ops, and nothing external is contacted.
import { test, describe, mock, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { makeRpc, cancellationHubspotStubs } from './helpers/cancellationFakes.js';
import { triggeredFields, PREVIOUS_REVISION_COLUMNS } from '../utils/bookingReviewChanges.js';

process.env.HUBSPOT_SYNC_WEBHOOK_SECRET = 'sync-secret-test-only';
process.env.BOOKING_LINK_SECRET = 'booking-link-secret-test-only';

const SETUP_SQL = fs.readFileSync(new URL('../../booking_details_setup.sql', import.meta.url), 'utf8');
const MIGRATION_SQL = fs.readFileSync(new URL('../../booking_review_audit_fields.sql', import.meta.url), 'utf8');
const ROLLBACK_SQL = fs.readFileSync(new URL('../../booking_review_audit_fields_rollback.sql', import.meta.url), 'utf8');
const ADMIN_ID = '00000000-0000-0000-0000-00000000000a';
const EMPLOYEE_ID = '00000000-0000-0000-0000-0000000000e1';
const CLIENT_ID = '00000000-0000-0000-0000-0000000000c1';
const STAFF_EMAILS = { [ADMIN_ID]: 'admin@example.com', [EMPLOYEE_ID]: 'reviewer@example.com' };

// Minimal stand-in for the production objects booking_details_setup.sql depends on.
const BASE_SCHEMA = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
  create table public.profiles (id uuid primary key, role text);
  create table public.quotes (
    id bigint generated always as identity primary key,
    reference_id text unique not null,
    pickup_city text, pickup_state text, delivery_city text, delivery_state text
  );
  insert into public.profiles (id, role) values ('${ADMIN_ID}', 'admin'), ('${EMPLOYEE_ID}', 'employee'), ('${CLIENT_ID}', 'client');
`;

async function newDatabase({ migrated }) {
  const pg = new PGlite();
  await pg.exec(BASE_SCHEMA);
  await pg.exec(SETUP_SQL);
  if (migrated) await pg.exec(MIGRATION_SQL);
  return pg;
}

let pg; // the database the routes use

// ---------- Supabase stand-in: booking_details + audit log + RPCs in Postgres, the rest in memory ----------
const PG_TABLES = new Set(['booking_details', 'booking_audit_log']);
const mem = { quotes: [], booking_selections: [], payment_authorizations: [], shipments: [], booking_cancellations: [] };
let nextId = 1;

function memFrom(table) {
  const st = { op: null, filters: [], payload: null, returning: false, single: false, order: null };
  const exec = () => {
    const rows = mem[table];
    const matched = rows.filter((r) => st.filters.every((f) => f(r)));
    if (st.op === 'insert') { rows.push({ id: nextId++, created_at: new Date(Date.now() + nextId).toISOString(), ...st.payload }); return { data: null, error: null }; }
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

const ident = (c) => { if (!/^[a-z_]+$/.test(c)) throw new Error(`unexpected column ${c}`); return c; };
function pgFrom(table) {
  const st = { op: 'select', cols: '*', filters: [], payload: null, order: null, limit: null, single: false };
  const exec = async () => {
    const params = [];
    const where = st.filters.map(([c, v]) => { params.push(v); return `${ident(c)} = $${params.length}`; });
    const whereSql = where.length ? ` where ${where.join(' and ')}` : '';
    let sql;
    if (st.op === 'update') {
      const sets = Object.entries(st.payload).map(([c, v]) => { params.push(v); return `${ident(c)} = $${params.length}`; });
      sql = `update public.${table} set ${sets.join(', ')}${whereSql} returning *`;
    } else {
      const cols = st.cols.trim() === '*' ? '*' : st.cols.split(',').map((c) => ident(c.trim())).join(', ');
      sql = `select ${cols} from public.${table}${whereSql}`
        + (st.order ? ` order by ${ident(st.order[0])} ${st.order[1] ? 'asc' : 'desc'}` : '')
        + (st.limit != null ? ` limit ${Number(st.limit)}` : '');
    }
    try {
      const { rows } = await pg.query(sql, params);
      return { data: st.single ? rows[0] ?? null : rows, error: null };
    } catch (error) {
      return { data: null, error };
    }
  };
  const b = {
    select(cols = '*') { if (st.op === 'select') st.cols = cols; return b; },
    update(p) { st.op = 'update'; st.payload = p; return b; },
    eq(c, v) { st.filters.push([c, v]); return b; },
    order(c, o) { st.order = [c, o?.ascending !== false]; return b; }, limit(n) { st.limit = n; return b; },
    maybeSingle() { st.single = true; return b; }, single() { st.single = true; return b; },
    then(res, rej) { return exec().then(res, rej); },
  };
  return b;
}

const PG_RPCS = new Set(['upsert_booking_details', 'resolve_material_change_review', 'confirm_booking_revision']);
const memRpc = makeRpc(mem);
async function rpc(name, args) {
  if (!PG_RPCS.has(name)) return memRpc(name, args);
  const keys = Object.keys(args);
  const sql = `select * from public.${name}(${keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(', ')})`;
  try {
    const { rows } = await pg.query(sql, keys.map((k) => args[k]));
    return { data: rows, error: null };
  } catch (error) {
    return { data: null, error };
  }
}
const from = (table) => (PG_TABLES.has(table) ? pgFrom(table) : memFrom(table));

// ---------- simulated Stripe, recorded HubSpot / email ----------
const sessions = [];
const fakeStripe = {
  checkout: { sessions: { async create(params, opts) { const s = { id: `cs_${sessions.length + 1}`, url: `https://checkout.invalid/${sessions.length + 1}`, payment_intent: null, livemode: false, params, opts }; sessions.push(s); return s; }, async expire() { return {}; } } },
  paymentIntents: { async retrieve() { return {}; }, async cancel() { return {}; } },
  webhooks: { constructEvent: (b) => JSON.parse(b.toString()) },
};
const reviewAlerts = [];
const hubspotCalls = [];
const hs = async (...a) => { hubspotCalls.push(a); return null; };

const realStripeClient = await import('../utils/stripeClient.js?real-for-route-review');
const auth = { admin: { async getUserById(id) { return { data: { user: STAFF_EMAILS[id] ? { id, email: STAFF_EMAILS[id] } : null }, error: null }; } } };
mock.module('../supabaseClient.js', { exports: { default: { from, rpc, auth } } });
mock.module('../utils/stripeClient.js', { exports: { getStripeClient: () => fakeStripe, getStripeEnvironment: () => 'test', isAmbiguousStripeError: realStripeClient.isAmbiguousStripeError, validateStripeKeyEnvironment: realStripeClient.validateStripeKeyEnvironment } });
mock.module('../utils/hubspotTickets.js', { exports: { finalizeCaptureOutcome: hs, syncCardHoldStatusToHubspot: hs, resolveTicketId: hs, getLatestTrackingStatusFromHubspot: hs, syncBookingDetailsToHubspot: hs, syncSelectedPackageToHubspot: hs, selectLatestPropertyHistoryEntry: () => null, formatPoc: () => '', toHubspotDateMillis: () => null, ...cancellationHubspotStubs(hs) } });
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: hs } });
mock.module('../notifications/adminAlerts.js', { exports: {
  sendRouteChangeReviewAlert: async (a) => { reviewAlerts.push(a); return { success: true }; },
  sendNewBusinessInquiryAlert: hs, sendBusinessInquiryConfirmationEmail: hs,
} });
// Sign-in stand-in with the real role rules: x-test-role decides who is calling.
mock.module('../middleware/auth.js', { exports: {
  requireAuth: (req, res, next) => {
    const role = req.headers['x-test-role'];
    if (!role) return res.status(401).json({ error: 'Missing auth token' });
    const id = { admin: ADMIN_ID, employee: EMPLOYEE_ID, client: CLIENT_ID }[role];
    req.user = { id, email: STAFF_EMAILS[id] || 'client@example.com' };
    req.userRole = role;
    return next();
  },
  requireOneOf: (roles) => (req, res, next) => (roles.includes(req.userRole) ? next() : res.status(403).json({ error: 'Forbidden' })),
  requireRole: (role) => (req, res, next) => (req.userRole === role ? next() : res.status(403).json({ error: 'Forbidden' })),
  requireClient: (_req, _res, next) => next(),
} });

const { default: hubspotSyncRouter } = await import('../routes/hubspotSyncRouter.js');
const { default: bookingRouter } = await import('../routes/bookingRouter.js');
const { default: shipmentsRouter } = await import('../routes/shipmentsRouter.js');
const { generateBookingToken } = await import('../utils/bookingLinks.js');

const app = express();
app.use(express.json());
app.use('/book', bookingRouter);
app.use('/api/integrations', hubspotSyncRouter);
app.use('/api', shipmentsRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const REF = 'RA-100917';
const token = generateBookingToken(REF);
const post = async (path, body, headers = {}) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const get = async (path, headers = {}) => {
  const r = await fetch(base + path, { headers });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
let syncClock = Date.parse('2026-12-17T10:00:00Z');

// Example Silver quote: $61.24 to Road America, $351.07 to the carrier, $412.31 total.
async function seedQuote({ pickupState = 'FL', deliveryState = 'FL', pickupCity = 'Orlando', deliveryCity = 'Tampa' } = {}) {
  mem.quotes.push({ id: 1, reference_id: REF, first_name: 'Jordan', last_name: 'Example', customer_email: 'customer@example.com', pickup_city: pickupCity, pickup_state: pickupState, delivery_city: deliveryCity, delivery_state: deliveryState, pricing_synced_at: null, pricing_status: null });
  await pg.query('insert into public.quotes (reference_id, pickup_city, pickup_state, delivery_city, delivery_state) values ($1, $2, $3, $4, $5)', [REF, pickupCity, pickupState, deliveryCity, deliveryState]);
  const sync = await post('/api/integrations/hubspot-pricing', {
    quote_number: REF, hs_lastmodifieddate: new Date((syncClock += 60000)).toISOString(), cd_pricing_status: 'Approved',
    gold_package__total_price: '598.00', silver_package__total_price: '412.31', silver_package__paid_to_ra: '61.24', silver_package__paid_to_carrier: '351.07',
  }, { 'X-Webhook-Secret': process.env.HUBSPOT_SYNC_WEBHOOK_SECRET });
  assert.equal(sync.status, 200);
  mem.booking_selections.push({ reference_id: REF, package: 'silver' });
}

// Keep valid availability fixtures in the future even when CI runs after a fixed calendar date.
const fixtureBaseTime = Date.now();
const availabilityDate = (daysAhead) => new Date(fixtureBaseTime + daysAhead * 86400000).toISOString().slice(0, 10);
const INSTRUCTIONS = 'Customer asks for a specific delivery date and mentions items left in the vehicle.';
const details = (over = {}) => ({
  token,
  pickupAddress: '100 Example Street', pickupUnit: null, pickupCity: 'Orlando', pickupState: 'FL', pickupZip: '32801',
  pickupContactName: 'Pat Example', pickupContactPhone: '5615550123',
  deliveryAddress: '200 Example Road', deliveryUnit: null, deliveryCity: 'Tampa', deliveryState: 'FL', deliveryZip: '33602',
  deliveryContactName: 'Sam Example', deliveryContactPhone: '8505550123',
  vehicleAvailableDate: availabilityDate(2), specialInstructions: INSTRUCTIONS,
  termsVersion: '2026-12-10', termsAccepted: true,
  ...over,
});
const submit = (over) => post('/book/api/submit-details-by-token', details(over));
const checkout = () => post('/book/api/create-checkout-session-by-token', { token });
const adminView = (role = 'admin') => get(`/api/admin/bookings/${REF}`, { 'x-test-role': role });
const resolve = (expectedRevision, role = 'admin') => post(`/api/admin/booking-details/${REF}/resolve-review`, { expectedRevision }, { 'x-test-role': role });
const row = async () => (await pg.query('select * from public.booking_details where reference_id = $1', [REF])).rows[0];
const audit = async () => (await pg.query('select action, performed_by, details from public.booking_audit_log where reference_id = $1 order by id', [REF])).rows;

function assertSilverHold(r) {
  assert.equal(r.status, 200, `checkout should succeed: ${JSON.stringify(r.body)}`);
  assert.equal(sessions.length, 1, 'exactly one simulated Checkout Session');
  const s = sessions[0].params;
  assert.equal(s.payment_intent_data.capture_method, 'manual', 'an authorization hold, never a charge');
  assert.equal(s.line_items[0].price_data.unit_amount, 6124, 'Silver: $61.24 payable to Road America');
  assert.equal(mem.payment_authorizations.length, 1);
  assert.equal(mem.payment_authorizations[0].amount_cents, 6124);
  assert.equal(mem.payment_authorizations[0].status, 'pending', 'recorded as pending until Stripe confirms; nothing marked authorized');
}

// ---------------------------------------------------------------------------------------------
describe('review decisions (real SQL): identical before and after the migration; audit names what changed', () => {
  // Calls upsert_booking_details() directly on its own database. A step { approve: true } runs the
  // staff release (resolve_material_change_review) on the current revision.
  async function decide(db, quote, steps) {
    await db.query('insert into public.quotes (reference_id, pickup_city, pickup_state, delivery_city, delivery_state) values ($1,$2,$3,$4,$5)', ['RA-100001', quote.pickupCity, quote.pickupState, quote.deliveryCity, quote.deliveryState]);
    let status;
    for (const s of steps) {
      if (s.approve) {
        const { rows: [cur] } = await db.query("select revision from public.booking_details where reference_id = 'RA-100001'");
        ({ rows: [{ out_status: status }] } = await db.query(`select * from public.resolve_material_change_review('RA-100001', '${ADMIN_ID}'::uuid, $1::bigint)`, [cur.revision]));
        continue;
      }
      const f = { ...details(), ...s };
      ({ rows: [{ out_status: status }] } = await db.query(
        `select * from public.upsert_booking_details(
          p_reference_id => 'RA-100001', p_pickup_address => $1, p_pickup_unit => null, p_pickup_city => $2, p_pickup_state => $3, p_pickup_zip => $4,
          p_pickup_contact_name => 'A', p_pickup_contact_phone => '5615550123', p_delivery_address => $5, p_delivery_unit => null,
          p_delivery_city => $6, p_delivery_state => $7, p_delivery_zip => $8, p_delivery_contact_name => 'B', p_delivery_contact_phone => '8505550123',
          p_vehicle_available_date => $9::date, p_special_instructions => $10, p_terms_version => 't', p_now => now())`,
        [f.pickupAddress, f.pickupCity, f.pickupState, f.pickupZip, f.deliveryAddress, f.deliveryCity, f.deliveryState, f.deliveryZip, f.vehicleAvailableDate, f.specialInstructions]));
    }
    const { rows: log } = await db.query("select details from public.booking_audit_log where action = 'review_flagged' order by id desc limit 1");
    return { status, mismatched: log[0]?.details?.mismatched_fields ?? null };
  }
  const QUOTE = { pickupCity: 'Orlando', pickupState: 'FL', deliveryCity: 'Tampa', deliveryState: 'FL' };

  const cases = [
    // [name, steps, status (same before and after), mismatched fields recorded after the migration]
    ['unchanged details', [{}], 'ready_for_payment', null],
    ['first submission with ZIP 32803 (sets the ZIP baseline)', [{ pickupZip: '32803' }], 'ready_for_payment', null],
    ['special instructions changed on resubmission', [{}, { specialInstructions: `${INSTRUCTIONS} Please call before delivery.` }], 'review_required', ['special_instructions']],
    ['availability date changed on resubmission', [{}, { vehicleAvailableDate: availabilityDate(5) }], 'review_required', ['vehicle_available_date']],
    ['ZIP changed on resubmission', [{}, { pickupZip: '32803' }], 'review_required', ['pickup_zip']],
    ['different pickup city on first submission', [{ pickupCity: 'Miami', pickupZip: '33101' }], 'review_required', ['pickup_city']],
    ['different delivery city and state on first submission', [{ deliveryCity: 'Dothan', deliveryState: 'AL', deliveryZip: '36301' }], 'review_required', ['delivery_city', 'delivery_state']],
    ['route change on resubmission', [{}, { deliveryCity: 'Tallahassee', deliveryZip: '32301' }], 'review_required', ['delivery_city', 'delivery_zip']],
    // No new flag: the latest review_flagged entry is still the one from the earlier instructions change.
    ['approved, then resubmitted unchanged', [{}, { specialInstructions: 'New note.' }, { approve: true }, { specialInstructions: 'New note.' }], 'ready_for_payment', ['special_instructions']],
    ['approved, then instructions changed again (compared with the approved terms)', [{}, { specialInstructions: 'New note.' }, { approve: true }, { specialInstructions: 'Another note.' }], 'review_required', ['special_instructions']],
  ];

  for (const [name, steps, status, mismatched] of cases) {
    test(name, async () => {
      const original = await newDatabase({ migrated: false });
      const migrated = await newDatabase({ migrated: true });
      try {
        const before = await decide(original, QUOTE, steps);
        const after = await decide(migrated, QUOTE, steps);
        assert.equal(before.status, status, 'current production function');
        assert.equal(after.status, status, 'same decision after the migration');
        assert.equal(before.mismatched, null, 'production audit entries have no field list today');
        assert.deepEqual(after.mismatched, mismatched, 'audit entry names what changed');
      } finally {
        await original.close(); await migrated.close();
      }
    });
  }

  test('email "triggered review" marking matches the database for every flagged submission', async () => {
    const db = await newDatabase({ migrated: true });
    try {
      let n = 0;
      for (const [, steps] of cases) {
        const ref = `RA-2000${String(++n).padStart(2, '0')}`;
        await db.query('insert into public.quotes (reference_id, pickup_city, pickup_state, delivery_city, delivery_state) values ($1,$2,$3,$4,$5)', [ref, QUOTE.pickupCity, QUOTE.pickupState, QUOTE.deliveryCity, QUOTE.deliveryState]);
        const quoteRow = { pickup_city: QUOTE.pickupCity, pickup_state: QUOTE.pickupState, delivery_city: QUOTE.deliveryCity, delivery_state: QUOTE.deliveryState };
        for (const s of steps) {
          if (s.approve) {
            const { rows: [cur] } = await db.query('select revision from public.booking_details where reference_id = $1', [ref]);
            await db.query(`select * from public.resolve_material_change_review($1, '${ADMIN_ID}'::uuid, $2::bigint)`, [ref, cur.revision]);
            continue;
          }
          const f = { ...details(), ...s };
          const { rows: [prev] } = await db.query(`select ${PREVIOUS_REVISION_COLUMNS} from public.booking_details where reference_id = $1`, [ref]);
          const flagsBefore = (await db.query("select count(*)::int c from public.booking_audit_log where reference_id = $1 and action = 'review_flagged'", [ref])).rows[0].c;
          await db.query(
            `select * from public.upsert_booking_details($1, $2, null, $3, $4, $5, 'A', '5615550123', $6, null, $7, $8, $9, 'B', '8505550123', $10::date, $11, 't', now())`,
            [ref, f.pickupAddress, f.pickupCity, f.pickupState, f.pickupZip, f.deliveryAddress, f.deliveryCity, f.deliveryState, f.deliveryZip, f.vehicleAvailableDate, f.specialInstructions]);
          const flags = (await db.query("select details from public.booking_audit_log where reference_id = $1 and action = 'review_flagged' order by id", [ref])).rows;
          if (flags.length > flagsBefore) {
            assert.deepEqual(triggeredFields(prev || null, f, quoteRow), flags.at(-1).details.mismatched_fields, `${ref}: email and database agree`);
          }
        }
      }
    } finally { await db.close(); }
  });

  test('booking functions stay callable by the backend only', async () => {
    const db = await newDatabase({ migrated: true });
    try {
      for (const role of ['anon', 'authenticated']) {
        await db.exec(`set role ${role}`);
        await assert.rejects(() => db.query("select * from public.upsert_booking_details('RA-1','a',null,'c','s','32801','n','5615550123','a',null,'c','s','33602','n','8505550123','2027-01-02'::date,null,'t',now())"), /permission denied/);
        await db.exec('reset role');
      }
    } finally { await db.close(); }
  });

  test('rollback restores the original function (no field list)', async () => {
    const db = await newDatabase({ migrated: true });
    try {
      await db.exec(ROLLBACK_SQL);
      const r = await decide(db, QUOTE, [{}, { specialInstructions: 'Changed.' }]);
      assert.equal(r.status, 'review_required');
      assert.equal(r.mismatched, null);
    } finally { await db.close(); }
  });
});

// ---------------------------------------------------------------------------------------------
describe('complete cycle through the real routes', () => {
  before(async () => { pg = await newDatabase({ migrated: true }); });
  after(async () => { await pg?.close(); });
  beforeEach(async () => {
    for (const t of Object.keys(mem)) mem[t].length = 0;
    sessions.length = 0; reviewAlerts.length = 0; hubspotCalls.length = 0;
    await pg.exec('delete from public.booking_audit_log; delete from public.booking_details; delete from public.quotes;');
  });

  // Approval must leave every customer field and price as it was, and start no payment or dispatch.
  const CUSTOMER_FIELDS = ['pickup_address', 'pickup_unit', 'pickup_city', 'pickup_state', 'pickup_zip', 'pickup_contact_name', 'pickup_contact_phone',
    'delivery_address', 'delivery_unit', 'delivery_city', 'delivery_state', 'delivery_zip', 'delivery_contact_name', 'delivery_contact_phone',
    'vehicle_available_date', 'special_instructions', 'revision'];
  async function approveAndCheckNoSideEffects(revision, role) {
    const before = await row();
    const quoteBefore = { ...mem.quotes[0] };
    const hubspotBefore = hubspotCalls.length;
    const r = await resolve(revision, role);
    assert.equal(r.status, 200, `approval should succeed: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.status, 'ready_for_payment');
    const afterRow = await row();
    for (const k of CUSTOMER_FIELDS) assert.deepEqual(afterRow[k], before[k], `${k} unchanged by approval`);
    assert.deepEqual(mem.quotes[0], quoteBefore, 'quote and prices unchanged by approval');
    assert.equal(mem.payment_authorizations.length, 0, 'no authorization created by approval');
    assert.equal(sessions.length, 0, 'no Stripe session created by approval');
    assert.equal(mem.shipments.length, 0, 'no shipment or dispatch record created by approval');
    assert.equal(hubspotCalls.length, hubspotBefore, 'no HubSpot update (card hold, capture, booking) from approval');
    return afterRow;
  }

  test('employee (routine reviewer) approves a review: approval recorded with who approved it', async () => {
    await seedQuote();
    await submit();
    const sub = await submit({ specialInstructions: `${INSTRUCTIONS}\nPlease call on arrival.` });
    assert.equal(sub.body.status, 'review_required');

    const view = await adminView('employee');
    assert.equal(view.status, 200);
    assert.equal(view.body.details.status, 'review_required');
    assert.equal(view.body.quote.silver_paid_to_ra, 61.24, 'employee sees prices');
    assert.ok(Array.isArray(view.body.auditLog), 'employee sees audit history');
    assert.deepEqual(view.body.auditLog[0].details.mismatched_fields, ['special_instructions'], 'and what changed');

    const approved = await approveAndCheckNoSideEffects(view.body.details.revision, 'employee');
    assert.equal(approved.approved_by, EMPLOYEE_ID, 'approved_by records the employee');
    const resolved = (await audit()).find((a) => a.action === 'review_resolved');
    assert.equal(resolved.performed_by, EMPLOYEE_ID);
    assert.equal(Number(resolved.details.revision), view.body.details.revision, 'audit records the approved revision');
    const shown = (await adminView('admin')).body.auditLog.find((e) => e.action === 'review_resolved');
    assert.equal(shown.performed_by_email, 'reviewer@example.com', 'admin console shows who approved');
    assertSilverHold(await checkout());
  });

  test('unauthorized callers cannot view or approve; outdated revisions are rejected', async () => {
    await seedQuote();
    await submit({ deliveryCity: 'Tallahassee', deliveryZip: '32301' });
    const { revision } = await row();
    assert.equal((await post(`/api/admin/booking-details/${REF}/resolve-review`, { expectedRevision: revision })).status, 401, 'not signed in');
    assert.equal((await resolve(revision, 'client')).status, 403, 'customer account');
    assert.equal((await adminView('client')).status, 403, 'customer account cannot view');
    assert.equal((await resolve(revision + 1, 'employee')).status, 409, 'wrong revision rejected (employee)');
    assert.equal((await resolve(revision - 1 || 99, 'admin')).status, 409, 'wrong revision rejected (admin)');
    assert.equal((await row()).status, 'review_required', 'still held');
    assert.equal((await checkout()).status, 409);
  });

  test('route change: held → staff alerted → admin approves → Silver available', async () => {
    await seedQuote();
    const sub = await submit({ deliveryCity: 'Tallahassee', deliveryZip: '32301' });
    assert.equal(sub.body.reviewRequired, true);
    assert.equal(sub.body.readyForPayment, false);
    assert.equal(reviewAlerts.length, 1, 'staff alerted once');
    const a = reviewAlerts[0];
    assert.equal(a.referenceId, REF);
    assert.equal(a.customerName, 'Jordan Example');
    assert.equal(a.revision, 1);
    assert.equal(a.updatedWhilePending, false);
    assert.deepEqual(a.changes.map((c) => [c.field, c.previous, c.submitted, c.triggered]), [['delivery_city', 'Tampa', 'Tallahassee', true]], 'first submission compares with the quoted route');
    assert.equal((await checkout()).status, 409, 'no checkout while in review');
    await approveAndCheckNoSideEffects((await row()).revision, 'admin');
    assertSilverHold(await checkout());
  });

  test('several changes at once: alert separates what triggered review from other changes', async () => {
    await seedQuote();
    await submit();
    const sub = await submit({
      deliveryCity: 'Tallahassee', deliveryZip: '32301', vehicleAvailableDate: availabilityDate(4),
      specialInstructions: 'Line one.\nLine two.', deliveryContactPhone: '8505550199', pickupUnit: 'Apt 4',
    });
    assert.equal(sub.body.status, 'review_required');
    assert.equal(reviewAlerts.length, 1);
    const a = reviewAlerts[0];
    assert.equal(a.revision, 2);
    const byField = Object.fromEntries(a.changes.map((c) => [c.field, c]));
    assert.deepEqual(a.changes.filter((c) => c.triggered).map((c) => c.field), ['delivery_city', 'delivery_zip', 'vehicle_available_date', 'special_instructions']);
    assert.deepEqual(a.changes.filter((c) => !c.triggered).map((c) => c.field), ['pickup_unit', 'delivery_contact_phone']);
    assert.equal(byField.delivery_contact_phone.previous, '8505550123');
    assert.equal(byField.delivery_contact_phone.submitted, '8505550199');
    assert.equal(byField.vehicle_available_date.previous, availabilityDate(2));
    assert.equal(a.previousInstructions, INSTRUCTIONS, 'full previous instructions');
    assert.equal(a.newInstructions, 'Line one.\nLine two.', 'full new instructions with line breaks');
    const flagged = (await audit()).filter((x) => x.action === 'review_flagged');
    assert.deepEqual(flagged.at(-1).details.mismatched_fields, a.changes.filter((c) => c.triggered).map((c) => c.field), 'email and audit agree on what triggered review');
    await approveAndCheckNoSideEffects((await row()).revision, 'employee');
    assertSilverHold(await checkout());
  });

  test('regression, instructions-only change: held at revision 2 → released at revision 4 → Silver available', async () => {
    // Route unchanged from the quote; the first submission sets the ZIP baseline; the customer then
    // resubmits with longer special instructions, which puts the booking in review at revision 2, and
    // resubmits twice more (revision 4). The stored Silver amount has more than two decimals (61.236).
    mem.quotes.push({ id: 1, reference_id: REF, first_name: 'Jordan', last_name: 'Example', customer_email: 'customer@example.com', pickup_city: 'Orlando', pickup_state: 'FL', delivery_city: 'Tampa', delivery_state: 'FL', pricing_synced_at: null, pricing_status: null });
    await pg.query("insert into public.quotes (reference_id, pickup_city, pickup_state, delivery_city, delivery_state) values ($1, 'Orlando', 'FL', 'Tampa', 'FL')", [REF]);
    const sync = await post('/api/integrations/hubspot-pricing', {
      quote_number: REF, hs_lastmodifieddate: new Date((syncClock += 60000)).toISOString(), cd_pricing_status: 'Approved',
      gold_package__total_price: '598.00', silver_package__total_price: '412.306', silver_package__paid_to_ra: '61.236', silver_package__paid_to_carrier: '351.07',
    }, { 'X-Webhook-Secret': process.env.HUBSPOT_SYNC_WEBHOOK_SECRET });
    assert.equal(sync.status, 200);
    mem.booking_selections.push({ reference_id: REF, package: 'silver' });

    const same = { pickupZip: '32803', vehicleAvailableDate: availabilityDate(1) };
    assert.equal((await submit({ ...same, specialInstructions: 'Gate code at pickup.' })).body.status, 'ready_for_payment');
    const later = await submit({ ...same, specialInstructions: `Gate code at pickup. ${INSTRUCTIONS}` });
    assert.equal(later.body.status, 'review_required', 'changed instructions are reviewed (not a location problem)');
    assert.equal(reviewAlerts.length, 1);
    assert.deepEqual(reviewAlerts[0].changes.map((c) => [c.field, c.triggered]), [['special_instructions', true]]);
    for (let i = 0; i < 2; i++) await submit({ ...same, specialInstructions: `Gate code at pickup. ${INSTRUCTIONS}` });
    assert.equal(reviewAlerts.length, 1, 'identical resubmissions while pending send no further email');
    const flagged = (await audit()).filter((a) => a.action === 'review_flagged');
    assert.equal(flagged.length, 1, 'flagged once, at revision 2');
    assert.deepEqual(flagged[0].details.mismatched_fields, ['special_instructions']);
    assert.equal((await checkout()).status, 409, 'held before staff action');

    const before = await row();
    assert.equal(before.revision, 4);
    assert.equal(before.pending_customer_confirmation, false);
    await approveAndCheckNoSideEffects(before.revision, 'employee');
    const q = mem.quotes[0];
    assert.deepEqual([q.silver_paid_to_ra, q.silver_paid_to_carrier, q.silver_total_price], [61.236, 351.07, 412.306], 'quoted prices untouched');
    const page = await post('/book/api/booking-details-by-token', { token });
    assert.equal(page.body.details.status, 'ready_for_payment', "customer's existing link now offers payment");
    assertSilverHold(await checkout()); // 61.236 → 6124 cents

    // A further instructions edit after approval goes back to review.
    assert.equal((await submit({ ...same, specialInstructions: 'Something new.' })).body.status, 'review_required');
  });

  test('customer edits again while review is pending: new alert for the new revision; approving the older revision is rejected', async () => {
    await seedQuote();
    await submit();
    await submit({ specialInstructions: 'First change.' });
    assert.equal(reviewAlerts.length, 1);
    const staffSaw = (await adminView('employee')).body.details.revision; // revision 2, from the first email

    const again = await submit({ specialInstructions: 'Second change.', pickupContactName: 'Pat Updated' });
    assert.equal(again.body.status, 'review_required', 'still in review');
    assert.equal(reviewAlerts.length, 2, 'staff emailed about the newer revision');
    const a = reviewAlerts[1];
    assert.equal(a.updatedWhilePending, true);
    assert.equal(a.revision, 3);
    assert.equal(a.previousInstructions, 'First change.');
    assert.equal(a.newInstructions, 'Second change.');
    const byField = Object.fromEntries(a.changes.map((c) => [c.field, c]));
    assert.equal(byField.special_instructions.triggered, true);
    assert.equal(byField.pickup_contact_name.triggered, false);
    assert.equal(byField.pickup_contact_name.previous, 'Pat Example');

    const stale = await resolve(staffSaw, 'employee');
    assert.equal(stale.status, 409, 'approval of the revision staff saw earlier is rejected');
    assert.match(stale.body.message, /changed since you reviewed it/);
    assert.equal((await row()).status, 'review_required');
    await approveAndCheckNoSideEffects(3, 'employee');
    assertSilverHold(await checkout());
  });

  test('genuine route change holds Silver', async () => {
    await seedQuote();
    const sub = await submit({ pickupCity: 'Miami', pickupZip: '33101' });
    assert.equal(sub.body.status, 'review_required');
    assert.equal((await checkout()).status, 409);
  });
});
