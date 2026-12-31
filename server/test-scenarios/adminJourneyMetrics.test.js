// Admin journey metrics route: paging through events, the response when the
// table is missing, aggregates-only output, and admin-only mounting.
import { test, mock, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { createMemorySupabase } from './helpers/memorySupabase.js';

const db = createMemorySupabase();
let missingTable = false;
const realFrom = db.client.from;
db.client.from = (table) => {
  if (table === 'journey_events' && missingTable) {
    const b = { select: () => b, gte: () => b, order: () => b, range: () => b, then: (res) => Promise.resolve({ data: null, error: { code: '42P01', message: 'relation "public.journey_events" does not exist' } }).then(res) };
    return b;
  }
  return realFrom(table);
};
mock.module('../supabaseClient.js', { exports: { default: db.client } });
const { default: router, loadEventsSince } = await import('../routes/adminJourneyMetricsRouter.js');

const app = express();
app.use('/m', router);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());
beforeEach(() => { db.reset(); missingTable = false; });

const day = '2026-12-10';
function seed(n) {
  for (let i = 0; i < n; i++) {
    const j = i.toString(16).padStart(32, '0');
    db.rows('journey_events').push({ id: i + 1, journey_id: j, event: 'quote_submitted', occurred_at: `${day}T10:00:${String(i % 60).padStart(2, '0')}.000Z`, device: 'mobile', detail: {} });
  }
}

test('reads every page of events (more than 1,000 rows)', async () => {
  seed(2500);
  const { rows, truncated } = await loadEventsSince(new Date('2026-12-01T00:00:00Z'), db.client);
  assert.equal(rows.length, 2500);
  assert.equal(truncated, false);
  const r = await fetch(`${base}/m?from=2026-12-01&to=2026-12-31`);
  const body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(body.totals.quoteRequests, 2500);
  assert.equal(JSON.stringify(body).includes('0000000000000000000000000000000a'), false, 'no journey ids in the response');
});

test('a missing table says analytics are not set up (503), without failing anything else', async () => {
  missingTable = true;
  const r = await fetch(`${base}/m`);
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /not set up yet/);
});

test('bad dates are a 400', async () => {
  const r = await fetch(`${base}/m?from=2026-12-20&to=2026-12-01`);
  assert.equal(r.status, 400);
});

test('money comes from payment records, keyed by pseudonymous journey id: only active holds are outstanding', async () => {
  const { journeyIdFor } = await import('../utils/journeyEvents.js');
  process.env.BOOKING_LINK_SECRET ||= 'test-only-secret';
  const refs = ['RA-500001', 'RA-500002', 'RA-500003', 'RA-500004', 'RA-500005'];
  refs.forEach((ref, i) => db.rows('journey_events').push({ id: i + 1, journey_id: journeyIdFor(ref), event: 'quote_submitted', occurred_at: `${day}T10:00:0${i}.000Z`, device: 'mobile', detail: {} }));
  const pay = (ref, status, amount, captured = null) => db.rows('payment_authorizations').push({ id: db.rows('payment_authorizations').length + 1, reference_id: ref, status, amount_cents: amount, captured_amount_cents: captured, created_at: `${day}T11:00:00.000Z` });
  pay('RA-500001', 'authorized', 10000);
  pay('RA-500002', 'captured', 20000, 19000);
  pay('RA-500003', 'expired', 30000);
  pay('RA-500004', 'canceled', 40000);
  pay('RA-500005', 'released', 50000);
  pay('RA-500005', 'capturing', 7000);
  const body = await (await fetch(`${base}/m?from=2026-12-01&to=2026-12-31`)).json();
  assert.equal(body.payments.source, 'payment_records');
  assert.equal(body.payments.outstandingHolds, 2);
  assert.equal(body.payments.outstandingAuthorizedCents, 17000);
  assert.equal(body.payments.grossPaymentsCollectedCents, 19000);
  assert.equal(JSON.stringify(body).includes('RA-5000'), false, 'references never leave the server');
});

test('mounted behind sign-in and the admin role only', () => {
  const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  assert.match(src, /app\.use\("\/api\/admin\/journey-metrics", requireAuth, requireRole\("admin"\), adminJourneyMetricsRouter\)/);
});
