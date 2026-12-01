// Staff booking view (GET /api/admin/bookings/:ref) returns the latest authorization (status and
// amounts) for manual refund handling; no broker-fee amount (calculated manually this release). Real route; sign-in stubbed as an employee;
// in-memory database. Nothing external is contacted.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const db = {
  quotes: [{ reference_id: 'RA-100400', pricing_status: 'approved', gold_total_price: 1850 }],
  booking_selections: [{ reference_id: 'RA-100400', package: 'gold', created_at: '2026-11-30T10:00:00Z' }],
  booking_details: [],
  booking_audit_log: [],
  payment_authorizations: [
    { reference_id: 'RA-100400', status: 'expired', package: 'gold', amount_cents: 185000, created_at: '2026-11-30T10:01:00Z' },
    { reference_id: 'RA-100400', status: 'captured', package: 'gold', amount_cents: 185000, captured_amount_cents: 185000, created_at: '2026-11-30T12:00:00Z' },
  ],
};
function from(table) {
  const st = { filters: [], order: null, limit: null, single: false };
  const b = {
    select() { return b; }, eq(c, v) { st.filters.push((r) => r[c] === v); return b; },
    order(c, o) { st.order = [c, o?.ascending !== false]; return b; }, limit(n) { st.limit = n; return b; },
    maybeSingle() { st.single = true; return b; },
    then(res, rej) {
      let rows = db[table].filter((r) => st.filters.every((f) => f(r)));
      if (st.order) { const [c, asc] = st.order; rows = [...rows].sort((x, y) => (x[c] < y[c] ? -1 : 1) * (asc ? 1 : -1)); }
      if (st.limit != null) rows = rows.slice(0, st.limit);
      return Promise.resolve({ data: st.single ? rows[0] ?? null : rows, error: null }).then(res, rej);
    },
  };
  return b;
}
const pass = (_req, _res, next) => next();
mock.module('../supabaseClient.js', { exports: { default: { from } } });
mock.module('../middleware/auth.js', { exports: { requireAuth: (req, _res, next) => { req.userRole = 'employee'; next(); }, requireRole: () => pass, requireOneOf: () => pass, requireClient: pass } });
mock.module('../notifications/adminAlerts.js', { exports: { sendNewBusinessInquiryAlert: async () => null, sendBusinessInquiryConfirmationEmail: async () => null } });
mock.module('../notifications/shipmentStatusNotifications.js', { exports: { notifyShipmentStatusChange: async () => null } });

const { default: shipmentsRouter } = await import('../routes/shipmentsRouter.js');
const app = express(); app.use(express.json()); app.use('/api', shipmentsRouter);
const server = app.listen(0); after(() => server.close());

test('staff booking view includes the latest authorization, without any broker-fee figure', async () => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/bookings/RA-100400`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.authorization.status, 'captured');
  assert.ok(!('broker_fee_cents' in body.authorization));
  assert.equal(body.authorization.captured_amount_cents, 185000);
});
