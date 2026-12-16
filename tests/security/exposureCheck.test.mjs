// The scheduled exposure monitor's decision logic.
// Run: npm run test:security
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isExposed, TABLES } from '../../scripts/security/check-public-exposure.mjs';

test('denied or empty is safe; any visible rows is an exposure; unknown is a failure', () => {
  assert.equal(isExposed(401, null), false);
  assert.equal(isExposed(403, null), false);
  assert.equal(isExposed(404, null), false);
  assert.equal(isExposed(200, '*/0'), false);
  assert.equal(isExposed(200, '0-292/293'), true); // the 2026-12-16 incident response
  assert.equal(isExposed(206, '0-0/1'), true);
  assert.equal(isExposed(200, '*/*'), null);
  assert.equal(isExposed(500, null), null);
});

test('monitor covers every server-only table, including quotes and shipments', () => {
  for (const t of ['quotes', 'shipments', 'payment_authorizations', 'booking_details', 'business_inquiries']) {
    assert.ok(TABLES.includes(t), t);
  }
});
