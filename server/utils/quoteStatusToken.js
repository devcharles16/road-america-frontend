// Short-lived, purpose-bound token that lets the browser which submitted a
// quote read that quote's status on the confirmation screen.
//
//   qs1.<base64url(JSON {r: referenceId, e: expiresAtUnixSeconds})>.<base64url HMAC-SHA256>
//
// Key separation: the HMAC key is derived from BOOKING_LINK_SECRET with HKDF
// (RFC 5869, Node's built-in crypto.hkdfSync) under its own label, so it never
// equals the booking-link key or the journey-id key. A status token is
// therefore never accepted as a booking link and vice versa (the formats also
// differ: booking tokens have two parts, these three). Possession of a quote
// reference alone grants nothing. Node's built-in crypto only.
import crypto from 'node:crypto';

/**
 * Rollback switch (no redeploy): QUOTE_CONFIRMATION_PRICES_DISABLED=true stops
 * issuing status tokens, so the confirmation screen shows "we'll email your
 * quote" exactly as before, and makes open screens stop showing prices.
 */
export function confirmationPricesDisabled(env = process.env) {
  return String(env.QUOTE_CONFIRMATION_PRICES_DISABLED || '').trim().toLowerCase() === 'true';
}

export const STATUS_TOKEN_TTL_SECONDS = 2 * 60 * 60; // the confirmation screen's lifetime, with margin
const PREFIX = 'qs1';
const REF_RE = /^RA-\d{5,12}$/;

/**
 * A 32-byte key for one purpose, derived from BOOKING_LINK_SECRET.
 * `label` must be unique per purpose (for example 'ra-quote-status-token-v1').
 */
export function deriveKey(label, env = process.env) {
  const secret = env.BOOKING_LINK_SECRET;
  if (!secret) throw new Error('BOOKING_LINK_SECRET is not set');
  return Buffer.from(crypto.hkdfSync('sha256', secret, 'road-america-key-derivation', label, 32));
}

const statusKey = (env) => deriveKey('ra-quote-status-token-v1', env);
const sign = (payloadB64, env) => crypto.createHmac('sha256', statusKey(env)).update(`${PREFIX}.${payloadB64}`).digest('base64url');

export function generateStatusToken(referenceId, { ttlSeconds = STATUS_TOKEN_TTL_SECONDS, nowMs = Date.now(), env = process.env } = {}) {
  if (!REF_RE.test(String(referenceId || ''))) throw new Error('invalid reference');
  const payload = { r: referenceId, e: Math.floor(nowMs / 1000) + ttlSeconds };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${PREFIX}.${payloadB64}.${sign(payloadB64, env)}`;
}

/**
 * { valid: true, referenceId, exp }
 * { valid: false, reason: 'malformed' | 'bad_signature' }
 * { valid: false, reason: 'expired', referenceId }   (signature valid; time ran out)
 */
export function verifyStatusToken(token, { nowMs = Date.now(), env = process.env } = {}) {
  if (typeof token !== 'string' || token.length > 512) return { valid: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX) return { valid: false, reason: 'malformed' };
  const [, payloadB64, signature] = parts;

  let expected;
  try {
    expected = sign(payloadB64, env);
  } catch {
    return { valid: false, reason: 'malformed' };
  }
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { valid: false, reason: 'bad_signature' };

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'malformed' };
  }
  const referenceId = payload?.r;
  const exp = Number(payload?.e);
  if (!REF_RE.test(String(referenceId || '')) || !Number.isFinite(exp)) return { valid: false, reason: 'malformed' };
  if (Math.floor(nowMs / 1000) > exp) return { valid: false, reason: 'expired', referenceId };
  return { valid: true, referenceId, exp };
}
