// Unit tests for readCaptureBefore (RA-01 Phase 1). Pure function: no Stripe, no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readCaptureBefore } from '../captureDeadline.js';

const NOW_MS = Date.parse('2026-12-26T15:00:00Z');
const NOW_S = NOW_MS / 1000;
const DAY = 24 * 60 * 60;
const pi = (capture_before, extra = {}) => ({
  id: 'pi_x',
  latest_charge: { id: 'ch_x', payment_method_details: { type: 'card', card: { brand: 'visa', last4: '4242', capture_before, ...extra } } },
});
const read = (p) => readCaptureBefore(p, { nowMs: NOW_MS });

test('converts Stripe seconds to the exact UTC instant', () => {
  const r = read(pi(NOW_S + 7 * DAY));
  assert.deepEqual(r, { captureBefore: '2027-01-02T15:00:00.000Z', reason: null });
  // Seconds, not milliseconds: 1 second later is exactly 1000 ms later.
  assert.equal(Date.parse(read(pi(NOW_S + 7 * DAY + 1)).captureBefore) - Date.parse(r.captureBefore), 1000);
});

test('deadlines shorter and longer than seven days are kept as reported', () => {
  assert.equal(read(pi(NOW_S + 2 * DAY + 3600)).captureBefore, '2026-12-28T16:00:00.000Z');
  assert.equal(read(pi(NOW_S + 30 * DAY)).captureBefore, '2027-01-25T15:00:00.000Z');
});

test('missing deadline: null with a reason, never an estimate', () => {
  assert.deepEqual(read(pi(undefined)), { captureBefore: null, reason: 'not_provided' });
  assert.deepEqual(read(pi(null)), { captureBefore: null, reason: 'not_provided' });
});

test('latest_charge not expanded, absent, or without card details: null', () => {
  assert.equal(read({ id: 'pi_x', latest_charge: 'ch_123' }).reason, 'charge_not_expanded');
  assert.equal(read({ id: 'pi_x', latest_charge: null }).reason, 'charge_not_expanded');
  assert.equal(read({ id: 'pi_x' }).reason, 'charge_not_expanded');
  assert.equal(read(undefined).reason, 'charge_not_expanded');
  assert.equal(read({ latest_charge: { id: 'ch_x' } }).reason, 'no_card_details');
  assert.equal(read({ latest_charge: { payment_method_details: { type: 'us_bank_account', us_bank_account: {} } } }).reason, 'no_card_details');
  assert.equal(read({ latest_charge: { payment_method_details: { card: 'x' } } }).reason, 'no_card_details');
});

test('malformed values are rejected, not interpreted', () => {
  for (const bad of [String(NOW_S + DAY), NOW_S + DAY + 0.5, 0, -1, NaN, Infinity, -Infinity, true, {}, [NOW_S + DAY], Number.MAX_SAFE_INTEGER + 2]) {
    assert.deepEqual(read(pi(bad)), { captureBefore: null, reason: 'invalid_value' }, `value ${String(bad)}`);
  }
});

test('implausible values are rejected: milliseconds by mistake, far past, far future', () => {
  assert.equal(read(pi((NOW_S + 7 * DAY) * 1000)).reason, 'out_of_range', 'a millisecond value is not accepted as seconds');
  assert.equal(read(pi(NOW_S - 2 * DAY)).reason, 'out_of_range');
  assert.equal(read(pi(NOW_S + 401 * DAY)).reason, 'out_of_range');
  assert.equal(read(pi(1)).reason, 'out_of_range');
});

test('range edges: up to 1 day past (delayed delivery, clock skew) and 400 days ahead are accepted', () => {
  assert.ok(read(pi(NOW_S - DAY)).captureBefore);
  assert.ok(read(pi(NOW_S + 400 * DAY)).captureBefore);
});

test('returns only the timestamp and a reason code: no card data', () => {
  const r = read(pi(NOW_S + 5 * DAY));
  assert.deepEqual(Object.keys(r).sort(), ['captureBefore', 'reason']);
  assert.ok(!JSON.stringify(r).includes('4242'));
});

test('never throws on hostile input', () => {
  const getterThrows = { get latest_charge() { throw new Error('boom'); } };
  assert.deepEqual(read(getterThrows), { captureBefore: null, reason: 'unreadable' });
  assert.doesNotThrow(() => read(Object.create(null)));
  assert.doesNotThrow(() => read(42));
  assert.doesNotThrow(() => read('pi_x'));
});
