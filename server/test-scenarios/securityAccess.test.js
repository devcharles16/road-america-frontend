// Security regression tests: role checks, record ownership (verified email,
// legacy auto-confirmed accounts, no re-linking), exact-match lookups, quote
// notification integrity (content from saved data, persistent duplicate
// prevention, safe retries) and rate limits.
// Real routers; sign-in stubbed (role/user from test headers); in-memory
// database. Nothing external is contacted.
import { test, mock, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

let db;
let missingTables = new Set();
const sent = [];
let failSends = {}; // kind -> remaining failures
const RECENT = () => new Date(Date.now() - 60 * 1000).toISOString();
const OLD = () => new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

function reset() {
  db = {
    shipments: [
      { id: 1, reference_id: 'RA-100001', customer_name: 'Ann Owner', customer_email: 'axb@example.test', customer_phone: '555-0001', vin: 'VIN-ANN', pickup_city: 'Miami', pickup_state: 'FL', delivery_city: 'Austin', delivery_state: 'TX', status: 'In Transit', eta: '2026-12-20', user_id: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z', vehicle_year: 2020, vehicle_make: 'Kia', vehicle_model: 'Soul' },
      { id: 2, reference_id: 'RA-100002', customer_name: 'Bo Other', customer_email: 'bo@example.test', customer_phone: '555-0002', vin: 'VIN-BO', pickup_city: 'Tampa', pickup_state: 'FL', delivery_city: 'Reno', delivery_state: 'NV', status: 'Quoted', eta: null, user_id: 'user-bo', created_at: '2026-12-03T00:00:00Z', updated_at: '2026-12-04T00:00:00Z' },
      { id: 3, reference_id: 'RA-100003', customer_name: 'Del', customer_email: 'del@example.test', status: 'Delivered', user_id: null, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-02T00:00:00Z' },
      // Same email as Ann's account, but already linked to a different account.
      { id: 4, reference_id: 'RA-100004', customer_name: 'Other Ann', customer_email: 'AXB@example.test', status: 'Quoted', user_id: 'user-someone-else', created_at: '2026-12-05T00:00:00Z', updated_at: '2026-12-05T00:00:00Z' },
    ],
    quotes: [
      { id: '11111111-1111-4111-8111-111111111111', reference_id: 'RA-200001', first_name: 'Nia', last_name: 'Saved', customer_name: 'Nia Saved', customer_email: 'New@Example.test', customer_phone: '555-0100', quote_status: 'Quoted', created_at: RECENT(), pickup_city: 'Miami', pickup_state: 'FL', delivery_city: 'Boston', delivery_state: 'MA', vehicle_year: 2022, vehicle_make: 'Toyota', vehicle_model: 'RAV4', running_condition: 'Running', transport_type: 'Open', pickup_window: 'This week', vehicle_height_mod: 'No', website_tracking_status: 'Quoted', updated_at: RECENT() },
      { id: '22222222-2222-4222-8222-222222222222', reference_id: 'RA-200002', first_name: 'Old', customer_email: 'old@example.test', quote_status: 'Quoted', created_at: OLD() },
    ],
    banners: [{ id: 1, message: 'Hello', is_active: false, type: 'info' }],
    quote_notifications: [],
  };
  missingTables = new Set();
  sent.length = 0;
  failSends = {};
}
reset();

// LIKE pattern semantics with backslash escapes, case-insensitive (Postgres ILIKE).
function ilikeToRegex(pattern) {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\' && i + 1 < pattern.length) { out += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
    if (c === '%') out += '.*';
    else if (c === '_') out += '.';
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, 'is');
}
const UNIQUE = { quote_notifications: ['reference_id', 'kind'] };
function from(table) {
  db[table] ??= [];
  const st = { f: [], op: 'select', p: null, single: false, order: null, limit: null };
  const b = {
    select() { return b; },
    insert(p) { st.op = 'insert'; st.p = p; return b; },
    update(p) { st.op = 'update'; st.p = p; return b; },
    upsert(p) { st.op = 'upsert'; st.p = p; return b; },
    eq(c, v) { st.f.push((r) => r[c] === v); return b; },
    is(c, v) { st.f.push((r) => (r[c] ?? null) === v); return b; },
    ilike(c, v) { const re = ilikeToRegex(String(v)); st.f.push((r) => r[c] != null && re.test(String(r[c]))); return b; },
    in(c, vs) { st.f.push((r) => vs.includes(r[c])); return b; },
    or() { throw new Error('hand-built .or() filter strings are not allowed'); },
    order(c, o) { st.order = [c, o?.ascending !== false]; return b; },
    limit(n) { st.limit = n; return b; },
    maybeSingle() { st.single = true; return b; },
    single() { st.single = true; return b; },
    then(res, rej) {
      if (missingTables.has(table)) {
        return Promise.resolve({ data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` } }).then(res, rej);
      }
      if (st.op === 'insert') {
        const keys = UNIQUE[table];
        if (keys && db[table].some((r) => keys.every((k) => r[k] === st.p[k]))) {
          return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } }).then(res, rej);
        }
        const row = { ...st.p };
        db[table].push(row);
        return Promise.resolve({ data: st.single ? { ...row } : [{ ...row }], error: null }).then(res, rej);
      }
      let rows = db[table].filter((r) => st.f.every((f) => f(r)));
      if (st.op === 'update') rows.forEach((r) => Object.assign(r, st.p));
      if (st.op === 'upsert') {
        const ex = db[table].find((r) => r.id === st.p.id);
        if (ex) Object.assign(ex, st.p); else db[table].push({ ...st.p });
        rows = [db[table].find((r) => r.id === st.p.id)];
      }
      if (st.order) { const [c, asc] = st.order; rows = [...rows].sort((x, y) => (x[c] < y[c] ? -1 : 1) * (asc ? 1 : -1)); }
      if (st.limit != null) rows = rows.slice(0, st.limit);
      const data = rows.map((r) => ({ ...r }));
      return Promise.resolve({ data: st.single ? data[0] ?? null : data, error: null }).then(res, rej);
    },
  };
  return b;
}

// Stand-in for the convert_quote_to_shipment database function (idempotent).
async function rpc(name, args) {
  if (name !== 'convert_quote_to_shipment') return { data: null, error: null };
  const q = db.quotes.find((x) => x.id === args.p_quote_id);
  if (!q) return { data: null, error: { message: 'Quote not found' } };
  let sh = db.shipments.find((x) => x.quote_id === q.id);
  if (!sh) db.shipments.push((sh = { id: 100 + db.shipments.length, quote_id: q.id, reference_id: q.reference_id, customer_email: q.customer_email, status: 'Pending Booking', user_id: null, created_at: '2026-12-16T00:00:00Z', updated_at: '2026-12-16T00:00:00Z' }));
  q.quote_status = 'Booked';
  return { data: sh.id, error: null };
}

// Account email-confirmation shapes (header x-test-confirmed):
//  real:   confirmed 1 hour after signup (a genuine confirmation)
//  auto:   confirmed at signup (created while "Confirm email" was off)
//  none:   not confirmed
function userFromHeaders(h) {
  const created = '2026-06-01T10:00:00.000Z';
  const kind = h['x-test-confirmed'] || 'real';
  const confirmed = kind === 'real' ? '2026-06-01T11:00:00.000Z' : kind === 'auto' ? '2026-06-01T10:00:00.500Z' : null;
  return { id: h['x-test-user'] || null, email: h['x-test-email'] || null, created_at: created, email_confirmed_at: confirmed };
}
mock.module('../supabaseClient.js', { exports: { default: { from, rpc } } });
mock.module('../middleware/auth.js', {
  exports: {
    requireAuth: (req, res, next) => {
      const role = req.headers['x-test-role'];
      if (!role) return res.status(401).json({ error: 'Missing auth token' });
      req.userRole = role === 'none' ? null : role;
      req.user = userFromHeaders(req.headers);
      next();
    },
    requireRole: (role) => (req, res, next) => (req.userRole === role ? next() : res.status(403).json({ error: 'Forbidden' })),
    requireOneOf: (roles) => (req, res, next) => (roles.includes(req.userRole) ? next() : res.status(403).json({ error: 'Forbidden' })),
    requireClient: (req, res, next) => (req.userRole === 'admin' || req.userRole === 'employee' ? res.status(403).json({ error: 'Forbidden' }) : next()),
  },
});
async function fakeSend(kind, x) {
  if (failSends[kind] > 0) { failSends[kind]--; return { success: false, error: { message: `${kind} provider down` } }; }
  sent.push({ kind, ...x });
  return { success: true };
}
mock.module('../notifications/adminAlerts.js', {
  exports: {
    sendNewQuoteAlert: (x) => fakeSend('admin', x),
    sendQuoteConfirmationEmail: (x) => fakeSend('customer', x),
    sendNewBusinessInquiryAlert: async () => null,
    sendBusinessInquiryConfirmationEmail: async () => null,
  },
});
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: async () => null } });

const { default: shipmentsRouter, hasVerifiedEmail } = await import('../routes/shipmentsRouter.js');
const { default: bannerRouter } = await import('../routes/bannerRouter.js');
const { default: notifyRouter } = await import('../routes/quoteNotificationsRouter.js');
const ledger = await import('../notifications/quoteNotificationLedger.js');
const limits = await import('../middleware/rateLimit.js');

beforeEach(() => {
  reset();
  ledger.resetLedgerForTests();
  for (const l of [limits.trackingLimiter, limits.quoteNotificationLimiter, limits.bookingEmailLookupLimiter, limits.bookingTokenLimiter]) l.reset();
  delete process.env.RATE_LIMIT_DISABLED;
});

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use('/api/notifications', notifyRouter);
app.use('/api', bannerRouter);
app.use('/api', shipmentsRouter);
const server = app.listen(0);
after(() => server.close());
const url = (p) => `http://127.0.0.1:${server.address().port}${p}`;
const H = {
  none: {},
  client: { 'x-test-role': 'client', 'x-test-user': 'user-ann', 'x-test-email': 'axb@example.test' },
  employee: { 'x-test-role': 'employee', 'x-test-user': 'user-emp' },
  admin: { 'x-test-role': 'admin', 'x-test-user': 'user-admin' },
};
const call = (method, p, headers = {}, body) =>
  fetch(url(p), { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });

// ---------- staff endpoints ----------
test('live shipments: 401 signed out, 403 customers, staff get active shipments only', async () => {
  assert.equal((await call('GET', '/api/admin/live-shipments')).status, 401);
  assert.equal((await call('GET', '/api/admin/live-shipments', H.client)).status, 403);
  for (const who of ['employee', 'admin']) {
    const r = await call('GET', '/api/admin/live-shipments', H[who]);
    assert.equal(r.status, 200);
    const refs = (await r.json()).map((x) => x.referenceId ?? x.reference_id);
    assert.ok(refs.includes('RA-100001') && !refs.includes('RA-100003'));
  }
});

test('quote status: staff only, only the two allowed values, valid ids', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  assert.equal((await call('PATCH', `/api/admin/quotes/${id}/status`, H.none, { status: 'converted' })).status, 401);
  assert.equal((await call('PATCH', `/api/admin/quotes/${id}/status`, H.client, { status: 'converted' })).status, 403);
  assert.equal((await call('PATCH', `/api/admin/quotes/${id}/status`, H.employee, { status: 'Booked' })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/quotes/not-a-uuid/status`, H.employee, { status: 'converted' })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/quotes/33333333-3333-4333-8333-333333333333/status`, H.employee, { status: 'converted' })).status, 404);
  assert.equal(db.quotes[0].quote_status, 'Quoted');
  assert.equal((await call('PATCH', `/api/admin/quotes/${id}/status`, H.employee, { status: 'converted' })).status, 200);
  assert.equal(db.quotes[0].quote_status, 'Converted');
  assert.equal((await call('PATCH', `/api/admin/quotes/${id}/status`, H.admin, { status: 'closed_not_converted' })).status, 200);
  assert.equal(db.quotes[0].quote_status, 'Closed - Not Converted');
});

test('banner: staff only, validated; customers cannot change it', async () => {
  assert.equal((await call('PUT', '/api/admin/banner', H.none, { message: 'x' })).status, 401);
  assert.equal((await call('PUT', '/api/admin/banner', H.client, { message: 'defaced' })).status, 403);
  assert.equal(db.banners[0].message, 'Hello');
  assert.equal((await call('PUT', '/api/admin/banner', H.employee, { type: 'blink' })).status, 400);
  assert.equal((await call('PUT', '/api/admin/banner', H.employee, { is_active: 'yes' })).status, 400);
  assert.equal((await call('PUT', '/api/admin/banner', H.employee, { message: 'x'.repeat(501) })).status, 400);
  const r = await call('PUT', '/api/admin/banner', H.admin, { message: 'Storm delays', is_active: true, type: 'warning' });
  assert.equal(r.status, 200);
  assert.deepEqual(db.banners[0], { id: 1, message: 'Storm delays', is_active: true, type: 'warning' });
});

// ---------- public tracking ----------
test('tracking: LIKE wildcards in the email never match someone else', async () => {
  for (const email of ['%', '%@example.test', 'a_b@example.test', '_xb@example.test', 'AXB@%']) {
    const r = await call('GET', `/api/track?referenceId=RA-100001&email=${encodeURIComponent(email)}`);
    assert.equal(r.status, 404, `email "${email}" must not match`);
  }
});

test('tracking: exact email (any case) works and returns progress only, no personal data', async () => {
  const r = await call('GET', `/api/track?referenceId=RA-100001&email=${encodeURIComponent(' AXB@Example.TEST ')}`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual(Object.keys(body).sort(), ['createdAt', 'deliveryCity', 'deliveryState', 'eta', 'pickupCity', 'pickupState', 'referenceId', 'status', 'updatedAt']);
  const q = await call('GET', `/api/track?referenceId=RA-200001&email=${encodeURIComponent('new@example.test')}`);
  assert.equal(q.status, 200);
  const qb = await q.json();
  assert.equal(qb.status, 'Quoted');
  for (const k of ['customerEmail', 'customerPhone', 'vin', 'customerName', 'userId', 'id']) assert.ok(!(k in qb), k);
});

test('tracking: rate limited per client (429 with Retry-After); kill switch turns limits off', async () => {
  for (let i = 0; i < 30; i++) assert.equal((await call('GET', '/api/track?referenceId=RA-1&email=a%40b.c')).status, 404);
  const r = await call('GET', '/api/track?referenceId=RA-1&email=a%40b.c');
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get('retry-after')) > 0);
  process.env.RATE_LIMIT_DISABLED = 'true';
  assert.equal((await call('GET', '/api/track?referenceId=RA-1&email=a%40b.c')).status, 404);
});

// ---------- customer accounts / ownership ----------
test('verified-email rule: genuine confirmation yes; auto-confirmed legacy or unconfirmed no', () => {
  const created = '2026-06-01T10:00:00.000Z';
  assert.equal(hasVerifiedEmail({ created_at: created, email_confirmed_at: '2026-06-01T10:05:00Z' }, {}), true);
  assert.equal(hasVerifiedEmail({ created_at: created, email_confirmed_at: '2026-06-01T10:00:01Z' }, {}), false);
  assert.equal(hasVerifiedEmail({ created_at: created, email_confirmed_at: null }, {}), false);
  assert.equal(hasVerifiedEmail({ created_at: created }, {}), false);
  // Accounts created after "Confirm email" was enforced are verified by definition.
  assert.equal(hasVerifiedEmail({ created_at: created, email_confirmed_at: '2026-06-01T10:00:01Z' }, { EMAIL_VERIFICATION_ENFORCED_SINCE: '2026-05-01T00:00:00Z' }), true);
  assert.equal(hasVerifiedEmail({ created_at: created, email_confirmed_at: null }, { EMAIL_VERIFICATION_ENFORCED_SINCE: '2026-05-01T00:00:00Z' }), false);
});

test('my shipments: linked shipments always; unlinked by email only with a verified email; never another account’s', async () => {
  assert.equal((await call('GET', '/api/my-shipments')).status, 401);
  assert.equal((await call('GET', '/api/my-shipments', H.employee)).status, 403);
  const refs = async (h) => (await (await call('GET', '/api/my-shipments', h)).json()).map((s) => s.referenceId).sort();

  // Verified account: its unlinked shipment by exact email; NOT RA-100004 (same email, other account).
  assert.deepEqual(await refs(H.client), ['RA-100001']);
  // Legacy auto-confirmed and unconfirmed accounts: no email matching.
  assert.deepEqual(await refs({ ...H.client, 'x-test-confirmed': 'auto' }), []);
  assert.deepEqual(await refs({ ...H.client, 'x-test-confirmed': 'none' }), []);
  // Wildcard-like emails never match others.
  assert.deepEqual(await refs({ 'x-test-role': 'client', 'x-test-user': 'u-x', 'x-test-email': 'a_b@example.test' }), []);
  assert.deepEqual(await refs({ 'x-test-role': 'client', 'x-test-user': 'u-y', 'x-test-email': '%' }), []);
  // Linked by account id regardless of email or confirmation.
  assert.deepEqual(await refs({ 'x-test-role': 'client', 'x-test-user': 'user-bo', 'x-test-email': 'x@example.test', 'x-test-confirmed': 'none' }), ['RA-100002']);
  assert.deepEqual(await refs({ 'x-test-role': 'client', 'x-test-user': 'user-someone-else', 'x-test-email': 'zz@example.test' }), ['RA-100004']);
});

test('convert quote to shipment: staff only, succeeds, idempotent, never moves an already-linked shipment', async () => {
  const quoteId = '11111111-1111-4111-8111-111111111111';
  assert.equal((await call('POST', '/api/shipments/from-quote', H.none, { quoteId })).status, 401);
  assert.equal((await call('POST', '/api/shipments/from-quote', H.client, { quoteId })).status, 403);
  assert.equal((await call('POST', '/api/shipments/from-quote', H.employee, { quoteId, userId: null })).status, 201);
  const sh = () => db.shipments.filter((x) => x.quote_id === quoteId);
  assert.equal(sh().length, 1);
  assert.equal(sh()[0].user_id, null, 'no automatic link by email');
  assert.equal((await call('POST', '/api/shipments/from-quote', H.employee, { quoteId, userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })).status, 201);
  assert.equal(sh().length, 1, 'retry does not duplicate');
  assert.equal(sh()[0].user_id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  // A second, different account id does NOT re-link it.
  assert.equal((await call('POST', '/api/shipments/from-quote', H.employee, { quoteId, userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' })).status, 201);
  assert.equal(sh()[0].user_id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal((await call('POST', '/api/shipments/from-quote', H.employee, { quoteId, userId: 'not-a-uuid' })).status, 201);
  assert.equal(sh()[0].user_id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
});

// ---------- quote notifications ----------
const notify = (o = {}) => call('POST', '/api/notifications/new-quote', {}, { referenceId: 'RA-200001', email: 'new@example.test', ...o });

test('notifications: rejected requests send nothing', async () => {
  assert.equal((await call('POST', '/api/notifications/new-quote', {}, { email: 'x@example.test' })).status, 400);
  assert.equal((await notify({ referenceId: 'RA-999999' })).status, 404);
  assert.equal((await notify({ email: 'victim@example.test' })).status, 404);
  assert.equal((await notify({ referenceId: 'RA-200002', email: 'old@example.test' })).status, 409);
  assert.equal(sent.length, 0);
});

test('notifications: content comes only from the saved quote; caller-supplied content is ignored', async () => {
  const r = await notify({ email: 'NEW@example.test', firstName: 'Mallory', pickup: '<a href=http://evil>click</a>', phone: '000', vehicle: 'Spam', referenceId: 'RA-200001' });
  assert.equal(r.status, 200);
  const admin = sent.find((s) => s.kind === 'admin');
  const customer = sent.find((s) => s.kind === 'customer');
  assert.equal(customer.email, 'New@Example.test');
  for (const s of [admin, customer]) {
    assert.equal(s.firstName, 'Nia');
    assert.equal(s.pickup, 'Miami, FL');
    assert.equal(s.dropoff, 'Boston, MA');
    assert.equal(s.vehicle, '2022 Toyota RAV4');
    assert.equal(s.preferredPickupWindow, 'This week');
  }
  assert.equal(admin.phone, '555-0100');
  assert.ok(!JSON.stringify(sent).includes('evil') && !JSON.stringify(sent).includes('Mallory'));
});

test('notifications: persistent duplicate prevention survives a restart and concurrent calls', async () => {
  const [a, b] = await Promise.all([notify(), notify()]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.deepEqual(sent.map((s) => s.kind).sort(), ['admin', 'customer'], 'each email exactly once despite concurrent calls');
  assert.deepEqual(db.quote_notifications.map((r) => [r.kind, r.status]).sort(), [['admin', 'sent'], ['customer', 'sent']]);
  ledger.resetLedgerForTests(); // simulate a server restart / another instance
  const again = await (await notify()).json();
  assert.deepEqual(again.results, { admin: 'already-sent', customer: 'already-sent' });
  assert.equal(sent.length, 2);
});

test('notifications: a failed email is retried safely (only the failed one)', async () => {
  failSends.customer = 1;
  let body = await (await notify()).json();
  assert.deepEqual(body.results, { admin: 'sent', customer: 'failed' });
  assert.equal(db.quote_notifications.find((r) => r.kind === 'customer').status, 'failed');
  body = await (await notify()).json();
  assert.deepEqual(body.results, { admin: 'already-sent', customer: 'sent' });
  assert.deepEqual(sent.map((s) => s.kind), ['admin', 'customer']);
  assert.equal(db.quote_notifications.find((r) => r.kind === 'customer').attempts, 2);
});

test('notifications: staff retry endpoint (staff only, no time window, never re-sends delivered email)', async () => {
  db.quotes[1].customer_phone = '555-0200';
  failSends.admin = 1;
  // The public call is outside the window for this old quote, so staff retry is the path.
  assert.equal((await call('POST', '/api/notifications/retry/RA-200002')).status, 401);
  assert.equal((await call('POST', '/api/notifications/retry/RA-200002', H.client)).status, 403);
  let body = await (await call('POST', '/api/notifications/retry/RA-200002', H.employee)).json();
  assert.deepEqual(body.results, { admin: 'failed', customer: 'sent' });
  body = await (await call('POST', '/api/notifications/retry/RA-200002', H.admin)).json();
  assert.deepEqual(body.results, { admin: 'sent', customer: 'already-sent' });
  assert.equal((await call('POST', '/api/notifications/retry/RA-999999', H.admin)).status, 404);
});

test('notifications: retries stop after the attempt limit', async () => {
  failSends.customer = 99;
  for (let i = 0; i < ledger.MAX_ATTEMPTS; i++) await notify();
  const body = await (await notify()).json();
  assert.equal(body.results.customer, 'in-progress-or-exhausted');
  assert.equal(db.quote_notifications.find((r) => r.kind === 'customer').attempts, ledger.MAX_ATTEMPTS);
});

test('notifications: before the migration (no table), in-process duplicate prevention is used', async () => {
  missingTables.add('quote_notifications');
  await notify();
  const body = await (await notify()).json();
  assert.deepEqual(body.results, { admin: 'already-sent', customer: 'already-sent' });
  assert.equal(sent.length, 2);
  assert.equal(ledger.ledgerMode(), 'memory');
});

test('notifications: rate limited (429 after 10 calls in 10 minutes)', async () => {
  for (let i = 0; i < 10; i++) await notify({ referenceId: 'RA-999999' });
  assert.equal((await notify({ referenceId: 'RA-999999' })).status, 429);
});

// ---------- rate limiter keys ----------
test('rate-limit keys: booking uses the visitor address Netlify forwards; direct API ignores that header', () => {
  const req = { ip: '10.0.0.1', headers: { 'x-nf-client-connection-ip': '203.0.113.9' } };
  assert.equal(limits.bookingKey(req), 'nf:203.0.113.9');
  assert.equal(limits.ipKey(req), 'ip:10.0.0.1');
  assert.equal(limits.bookingKey({ ip: '10.0.0.2', headers: {} }), 'ip:10.0.0.2');
});

test('rate limiter: separate quotas per client, window expires', () => {
  let t = 0;
  const l = limits.createRateLimiter({ name: 't', windowMs: 1000, max: 2, now: () => t, env: {} });
  const run = (ip) => { let status = 200; l({ ip, headers: {} }, { set() {}, status(s) { status = s; return { json() {} }; } }, () => {}); return status; };
  assert.deepEqual([run('a'), run('a'), run('a'), run('b')], [200, 200, 429, 200]);
  t = 1500;
  assert.equal(run('a'), 200);
});
