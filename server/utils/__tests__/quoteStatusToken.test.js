import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateStatusToken, verifyStatusToken, deriveKey, STATUS_TOKEN_TTL_SECONDS } from '../quoteStatusToken.js';
import { generateBookingToken, verifyBookingToken } from '../bookingLinks.js';

const env = { BOOKING_LINK_SECRET: 'unit-test-secret-only' };
process.env.BOOKING_LINK_SECRET = env.BOOKING_LINK_SECRET;
const REF = 'RA-123456';
const NOW = Date.parse('2026-12-30T12:00:00Z');

test('round trip: a fresh token verifies for its reference', () => {
  const t = generateStatusToken(REF, { nowMs: NOW, env });
  assert.match(t, /^qs1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const r = verifyStatusToken(t, { nowMs: NOW + 1000, env });
  assert.deepEqual(r, { valid: true, referenceId: REF, exp: Math.floor(NOW / 1000) + STATUS_TOKEN_TTL_SECONDS });
});

test('expires after two hours, reporting the reference but not as valid', () => {
  const t = generateStatusToken(REF, { nowMs: NOW, env });
  assert.equal(verifyStatusToken(t, { nowMs: NOW + (STATUS_TOKEN_TTL_SECONDS - 1) * 1000, env }).valid, true);
  assert.deepEqual(verifyStatusToken(t, { nowMs: NOW + (STATUS_TOKEN_TTL_SECONDS + 2) * 1000, env }), { valid: false, reason: 'expired', referenceId: REF });
});

test('tampering with the reference or expiry invalidates the signature', () => {
  const t = generateStatusToken(REF, { nowMs: NOW, env });
  const [p, , s] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ r: 'RA-654321', e: Math.floor(NOW / 1000) + 99999 })).toString('base64url');
  assert.equal(verifyStatusToken(`${p}.${forged}.${s}`, { nowMs: NOW, env }).reason, 'bad_signature');
  assert.equal(verifyStatusToken(t.slice(0, -2) + 'AA', { nowMs: NOW, env }).reason, 'bad_signature');
});

test('a different secret never verifies', () => {
  const t = generateStatusToken(REF, { nowMs: NOW, env });
  assert.equal(verifyStatusToken(t, { nowMs: NOW, env: { BOOKING_LINK_SECRET: 'other' } }).reason, 'bad_signature');
});

test('malformed input is refused without throwing', () => {
  for (const bad of [undefined, null, '', 'RA-123456', 'qs1.abc', 'qs2.a.b', 'x'.repeat(600), 42, {}]) {
    assert.equal(verifyStatusToken(bad, { nowMs: NOW, env }).valid, false, String(bad));
  }
});

test('purpose separation: a booking link token is not a status token, and a status token is not a booking link', () => {
  const booking = generateBookingToken(REF);
  assert.equal(verifyStatusToken(booking, { env }).valid, false);
  assert.equal(verifyStatusToken(`qs1.${booking}`, { env }).valid, false);
  const status = generateStatusToken(REF, { env });
  assert.equal(verifyBookingToken(status).valid, false);
  const [, payload, sig] = status.split('.');
  assert.equal(verifyBookingToken(`${payload}.${sig}`).valid, false, 'stripping the prefix does not make a booking token');
});

test('derived keys differ per label and from the raw secret', () => {
  const a = deriveKey('ra-quote-status-token-v1', env);
  const b = deriveKey('ra-journey-id-v1', env);
  assert.equal(a.length, 32);
  assert.notDeepEqual(a, b);
  assert.notDeepEqual(a, Buffer.from(env.BOOKING_LINK_SECRET));
  assert.throws(() => deriveKey('x', {}), /BOOKING_LINK_SECRET/);
});

test('refuses to issue a token for an invalid reference', () => {
  assert.throws(() => generateStatusToken('not-a-ref', { env }));
});
