// Security regression tests: role checks, record ownership and exact-match
// lookups for the endpoints that replace the browser's former direct table
// access, plus the public tracking and quote-notification endpoints.
// Real routers; sign-in stubbed (role/user from test headers); in-memory
// database. Nothing external is contacted.
import { test, mock, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

let db;
const sent = [];
function reset() {
  const recent = new Date(Date.now() - 60 * 1000).toISOString();
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  db = {
    shipments: [
      { id: 1, reference_id: 'RA-100001', customer_name: 'Ann Owner', customer_email: 'axb@example.test', customer_phone: '555-0001', vin: 'VIN-ANN', pickup_city: 'Miami', pickup_state: 'FL', delivery_city: 'Austin', delivery_state: 'TX', status: 'In Transit', eta: '2026-12-20', user_id: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z', vehicle_year: 2020, vehicle_make: 'Kia', vehicle_model: 'Soul' },
      { id: 2, reference_id: 'RA-100002', customer_name: 'Bo Other', customer_email: 'bo@example.test', customer_phone: '555-0002', vin: 'VIN-BO', pickup_city: 'Tampa', pickup_state: 'FL', delivery_city: 'Reno', delivery_state: 'NV', status: 'Quoted', eta: null, user_id: 'user-bo', created_at: '2026-12-03T00:00:00Z', updated_at: '2026-12-04T00:00:00Z' },
      { id: 3, reference_id: 'RA-100003', customer_name: 'Del', customer_email: 'del@example.test', status: 'Delivered', created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-02T00:00:00Z' },
    ],
    quotes: [
      { id: '11111111-1111-4111-8111-111111111111', reference_id: 'RA-200001', customer_email: 'New@Example.test', customer_name: 'Nia', quote_status: 'Quoted', created_at: recent, pickup_city: 'Miami', pickup_state: 'FL', delivery_city: 'Boston', delivery_state: 'MA', website_tracking_status: 'Quoted', updated_at: recent },
      { id: '22222222-2222-4222-8222-222222222222', reference_id: 'RA-200002', customer_email: 'old@example.test', quote_status: 'Quoted', created_at: old },
    ],
    banners: [{ id: 1, message: 'Hello', is_active: false, type: 'info' }],
  };
  sent.length = 0;
}
reset();
beforeEach(async () => { reset(); (await import('../routes/quoteNotificationsRouter.js')).resetSentRefsForTests(); });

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
function from(table) {
  db[table] ??= [];
  const st = { f: [], op: 'select', p: null, single: false, order: null, limit: null };
  const b = {
    select() { return b; },
    update(p) { st.op = 'update'; st.p = p; return b; },
    upsert(p) { st.op = 'upsert'; st.p = p; return b; },
    eq(c, v) { st.f.push((r) => r[c] === v); return b; },
    ilike(c, v) { const re = ilikeToRegex(String(v)); st.f.push((r) => r[c] != null && re.test(String(r[c]))); return b; },
    in(c, vs) { st.f.push((r) => vs.includes(r[c])); return b; },
    or() { throw new Error('hand-built .or() filter strings are not allowed'); },
    order(c, o) { st.order = [c, o?.ascending !== false]; return b; },
    limit(n) { st.limit = n; return b; },
    maybeSingle() { st.single = true; return b; },
    single() { st.single = true; return b; },
    then(res, rej) {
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
mock.module('../supabaseClient.js', { exports: { default: { from, rpc } } });
mock.module('../middleware/auth.js', {
  exports: {
    requireAuth: (req, res, next) => {
      const role = req.headers['x-test-role'];
      if (!role) return res.status(401).json({ error: 'Missing auth token' });
      req.userRole = role === 'none' ? null : role;
      req.user = { id: req.headers['x-test-user'] || null, email: req.headers['x-test-email'] || null };
      next();
    },
    requireRole: (role) => (req, res, next) => (req.userRole === role ? next() : res.status(403).json({ error: 'Forbidden' })),
    requireOneOf: (roles) => (req, res, next) => (roles.includes(req.userRole) ? next() : res.status(403).json({ error: 'Forbidden' })),
    requireClient: (req, res, next) => (req.userRole === 'admin' || req.userRole === 'employee' ? res.status(403).json({ error: 'Forbidden' }) : next()),
  },
});
mock.module('../notifications/adminAlerts.js', {
  exports: {
    sendNewQuoteAlert: async (x) => { sent.push({ kind: 'admin', ...x }); return { success: true }; },
    sendQuoteConfirmationEmail: async (x) => { sent.push({ kind: 'customer', ...x }); return { success: true }; },
    sendNewBusinessInquiryAlert: async () => null,
    sendBusinessInquiryConfirmationEmail: async () => null,
  },
});
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: async () => null } });

const { default: shipmentsRouter } = await import('../routes/shipmentsRouter.js');
const { default: bannerRouter } = await import('../routes/bannerRouter.js');
const { default: notifyRouter } = await import('../routes/quoteNotificationsRouter.js');
const app = express();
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
    const rows = await r.json();
    assert.deepEqual(rows.map((x) => x.referenceId ?? x.reference_id), ['RA-100002', 'RA-100001']);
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
  let r = await call('PATCH', `/api/admin/quotes/${id}/status`, H.employee, { status: 'converted' });
  assert.equal(r.status, 200);
  assert.equal(db.quotes[0].quote_status, 'Converted');
  r = await call('PATCH', `/api/admin/quotes/${id}/status`, H.admin, { status: 'closed_not_converted' });
  assert.equal(r.status, 200);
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
  assert.equal(body.status, 'In Transit');
  const q = await call('GET', `/api/track?referenceId=RA-200001&email=${encodeURIComponent('new@example.test')}`);
  assert.equal(q.status, 200);
  const qb = await q.json();
  assert.equal(qb.status, 'Quoted');
  assert.ok(!('customerEmail' in qb) && !('customerPhone' in qb) && !('vin' in qb) && !('customerName' in qb));
});

// ---------- customer accounts ----------
test('my shipments: customers see only their own (by account or exact email)', async () => {
  assert.equal((await call('GET', '/api/my-shipments')).status, 401);
  assert.equal((await call('GET', '/api/my-shipments', H.employee)).status, 403);
  let r = await call('GET', '/api/my-shipments', H.client);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).map((s) => s.referenceId), ['RA-100001']);
  // An account whose email contains a LIKE wildcard must not match others.
  r = await call('GET', '/api/my-shipments', { 'x-test-role': 'client', 'x-test-user': 'user-x', 'x-test-email': 'a_b@example.test' });
  assert.deepEqual(await r.json(), []);
  r = await call('GET', '/api/my-shipments', { 'x-test-role': 'client', 'x-test-user': 'user-y', 'x-test-email': '%' });
  assert.deepEqual(await r.json(), []);
  // Linked by account id.
  r = await call('GET', '/api/my-shipments', { 'x-test-role': 'client', 'x-test-user': 'user-bo', 'x-test-email': 'someone-else@example.test' });
  assert.deepEqual((await r.json()).map((s) => s.referenceId), ['RA-100002']);
});

// ---------- quote notification ----------
const quoteBody = (o = {}) => ({ referenceId: 'RA-200001', email: 'new@example.test', firstName: 'Nia', pickup: 'Miami, FL', dropoff: 'Boston, MA', ...o });

test('quote notification: only for a just-saved quote, only to its own email', async () => {
  assert.equal((await call('POST', '/api/notifications/new-quote', {}, { email: 'x@example.test' })).status, 400);
  assert.equal((await call('POST', '/api/notifications/new-quote', {}, quoteBody({ referenceId: 'RA-999999' }))).status, 404);
  assert.equal((await call('POST', '/api/notifications/new-quote', {}, quoteBody({ email: 'victim@example.test' }))).status, 404);
  assert.equal((await call('POST', '/api/notifications/new-quote', {}, quoteBody({ referenceId: 'RA-200002', email: 'old@example.test' }))).status, 409);
  assert.equal(sent.length, 0, 'nothing may be sent for rejected requests');

  const r = await call('POST', '/api/notifications/new-quote', {}, quoteBody({ email: 'NEW@example.test' }));
  assert.equal(r.status, 200);
  assert.deepEqual(sent.map((s) => s.kind), ['admin', 'customer']);
  assert.equal(sent.find((s) => s.kind === 'customer').email, 'New@Example.test', 'customer email always comes from the saved quote');

  const again = await call('POST', '/api/notifications/new-quote', {}, quoteBody());
  assert.equal(again.status, 200);
  assert.equal((await again.json()).alreadySent, true);
  assert.equal(sent.length, 2, 'emails are sent at most once per quote');
});

test('convert quote to shipment: staff only, succeeds (no 500), links a valid account id, idempotent', async () => {
  const quoteId = '11111111-1111-4111-8111-111111111111';
  assert.equal((await call('POST', '/api/shipments/from-quote', H.none, { quoteId })).status, 401);
  assert.equal((await call('POST', '/api/shipments/from-quote', H.client, { quoteId })).status, 403);
  let r = await call('POST', '/api/shipments/from-quote', H.employee, { quoteId, userId: null });
  assert.equal(r.status, 201, 'conversion must not fail after creating the shipment');
  r = await call('POST', '/api/shipments/from-quote', H.employee, { quoteId, userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
  assert.equal(r.status, 201);
  const created = db.shipments.filter((x) => x.quote_id === quoteId);
  assert.equal(created.length, 1, 'retrying does not create a duplicate');
  assert.equal(created[0].user_id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  r = await call('POST', '/api/shipments/from-quote', H.employee, { quoteId, userId: 'not-a-uuid' });
  assert.equal(r.status, 201);
  assert.equal(db.shipments.find((x) => x.quote_id === quoteId).user_id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'invalid ids are ignored');
});
