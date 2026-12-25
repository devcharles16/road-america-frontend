// Unit tests for isMissingCaptureBeforeColumn (RA-01 Phase 1 review correction).
// The fallback (record the authorization without the deadline) may run ONLY when the primary
// error message says capture_before itself is the missing column. Error texts below follow
// PostgREST (PGRST204) and Postgres (42703) message formats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMissingCaptureBeforeColumn as isMissing } from '../paymentAuthorizations.js';

const pgrst = (column, extra = {}) => ({ code: 'PGRST204', message: `Could not find the '${column}' column of 'payment_authorizations' in the schema cache`, details: null, hint: null, ...extra });

test('genuine missing capture_before column, PostgREST PGRST204', () => {
  assert.equal(isMissing(pgrst('capture_before')), true);
});

test('genuine missing capture_before column, Postgres 42703 (both message forms)', () => {
  assert.equal(isMissing({ code: '42703', message: 'column "capture_before" of relation "payment_authorizations" does not exist' }), true);
  assert.equal(isMissing({ code: '42703', message: 'column "capture_before" does not exist' }), true);
});

test('unrelated missing column whose hint or details mention capture_before: not a match', () => {
  assert.equal(isMissing(pgrst('captured_amount', { hint: "Perhaps you meant the 'capture_before' column of 'payment_authorizations'." })), false);
  assert.equal(isMissing(pgrst('expires_at_estimate', { details: 'capture_before' })), false);
  assert.equal(isMissing({ code: '42703', message: 'column "captured_at" does not exist', hint: 'Perhaps you meant to reference the column "payment_authorizations.capture_before".' }), false);
});

test('partial column names are rejected (capture_before_backup, prefixes, suffixes)', () => {
  for (const col of ['capture_before_backup', 'old_capture_before', 'capture_befor', 'capture_before2', 'CAPTURE_BEFORE']) {
    assert.equal(isMissing(pgrst(col)), false, `PGRST204 ${col}`);
    assert.equal(isMissing({ code: '42703', message: `column "${col}" of relation "payment_authorizations" does not exist` }), false, `42703 ${col}`);
  }
});

test('capture_before missing from a DIFFERENT table: not a match under either code', () => {
  for (const table of ['other_table', 'payment_authorizations_archive', 'old_payment_authorizations', 'quotes', 'public.payment_authorizations', 'PAYMENT_AUTHORIZATIONS', '']) {
    assert.equal(isMissing({ code: 'PGRST204', message: `Could not find the 'capture_before' column of '${table}' in the schema cache` }), false, `PGRST204 ${table}`);
    assert.equal(isMissing({ code: '42703', message: `column "capture_before" of relation "${table}" does not exist` }), false, `42703 ${table}`);
  }
  // The Postgres form without a relation stays accepted (covered above as genuine).
  assert.equal(isMissing({ code: '42703', message: 'column "capture_before" does not exist' }), true);
});

test('capture_before mentioned elsewhere in the primary message is not enough', () => {
  assert.equal(isMissing({ code: 'PGRST204', message: "Could not find the 'other' column of 'payment_authorizations' in the schema cache (capture_before)" }), false);
  assert.equal(isMissing({ code: '42703', message: 'column "x" does not exist near capture_before' }), false);
});

test('right message with the wrong error code: not a match (each code needs its own wording)', () => {
  const msg = pgrst('capture_before').message;
  // '42703' here: PostgREST wording under the Postgres code is not accepted either.
  for (const code of ['PGRST116', '42P01', '23505', '08006', '42703', '', undefined, null, 'constructor', '__proto__']) {
    assert.equal(isMissing({ code, message: msg }), false, `code ${String(code)}`);
  }
  assert.equal(isMissing({ code: 'PGRST204', message: 'column "capture_before" does not exist' }), false, 'Postgres wording under the PostgREST code');
});

test('unrelated database errors are never treated as the missing column', () => {
  assert.equal(isMissing({ code: '08006', message: 'connection failure' }), false);
  assert.equal(isMissing({ code: '23505', message: 'duplicate key value violates unique constraint "payment_authorizations_active_reference_idx"' }), false);
  assert.equal(isMissing({ code: '42501', message: 'permission denied for table payment_authorizations' }), false);
  assert.equal(isMissing(new Error('fetch failed')), false);
});

test('malformed error values do not throw and do not match', () => {
  for (const e of [null, undefined, {}, 'PGRST204', { code: 'PGRST204' }, { code: 'PGRST204', message: 42 }, { code: '42703', message: null }]) {
    assert.doesNotThrow(() => isMissing(e));
    assert.equal(isMissing(e), false);
  }
});
