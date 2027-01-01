// Shared-secret authentication for inbound integration webhooks
// (the X-Webhook-Secret header), with controlled, time-limited rotation.
//
// Each webhook has its own environment variable and nothing else:
//
//   <NAME>                          the current secret (required, unique per webhook)
//   <NAME>_PREVIOUS                 optional: the credential being retired
//   <NAME>_PREVIOUS_STARTED_AT      fixed rotation start, ISO 8601 with timezone
//   <NAME>_PREVIOUS_EXPIRES_AT      fixed end, at most 7 days after start
//
// With only a unique <NAME> set, behaviour is unchanged: one value,
// exact match. The previous credential is accepted only while all three _PREVIOUS
// variables are set, the expiry is valid and in the future, and the value is
// not used by any other webhook. Anything else fails closed: it is never
// accepted. Deleting <NAME>_PREVIOUS (or setting the expiry to a past time)
// stops accepting it on the next request after the new settings load.
//
// Secret values are never logged or returned. Logs name the variable only.
// See WEBHOOK_SECRET_ROTATION.md.

import crypto from 'node:crypto';

// Every secret-protected integration webhook. A credential configured for one
// of these never authenticates another.
export const WEBHOOK_SECRET_NAMES = Object.freeze([
  'HUBSPOT_SYNC_WEBHOOK_SECRET',
  'HUBSPOT_CAPTURE_WEBHOOK_SECRET',
  'HUBSPOT_TRACKING_WEBHOOK_SECRET',
  'HUBSPOT_CANCELLATION_WEBHOOK_SECRET',
]);

export const PREVIOUS_SUFFIX = '_PREVIOUS';
export const PREVIOUS_EXPIRES_SUFFIX = '_PREVIOUS_EXPIRES_AT';
export const MAX_OVERLAP_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const MAX_PROVIDED_LENGTH = 4096;

const HEADER = 'X-Webhook-Secret';
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000a-\u001f\u007f]/; // tab is legal in header values

function digest(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Constant-time string equality. Both sides are hashed to a fixed length
 * first, so neither the content nor the length of the expected value leaks
 * through timing. Non-strings and empty strings never match.
 */
export function secretsEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (provided.length === 0 || expected.length === 0) return false;
  return crypto.timingSafeEqual(digest(provided), digest(expected));
}

/**
 * Why a provided header value is unusable, or null if it is usable.
 * allowedLength: the configured secret's length, so an existing long secret
 * is never refused by the size limit.
 */
export function providedProblem(provided, allowedLength = 0) {
  if (provided === undefined || provided === null || provided === '') return 'missing';
  if (typeof provided !== 'string') return 'malformed';
  if (provided.trim() === '') return 'missing';
  if (provided.length > Math.max(MAX_PROVIDED_LENGTH, allowedLength) || CONTROL_CHARS.test(provided)) return 'malformed';
  return null;
}

// Check the written date before applying the offset. Date.parse otherwise
// silently carries February 29 in non-leap years into March.
function parseRotationTime(text) {
  if (!ISO_WITH_ZONE.test(text) || Number(text.slice(11, 13)) > 23) return NaN;
  const day = text.slice(0, 10);
  const midnight = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) return NaN;
  return Date.parse(text);
}

function peerValues(envVarName, env, peers) {
  const values = [];
  for (const peer of peers) {
    if (peer === envVarName) continue;
    for (const key of [peer, peer + PREVIOUS_SUFFIX]) {
      const v = env[key];
      if (typeof v === 'string' && v !== '') values.push(v);
    }
  }
  return values;
}

/**
 * The state of a webhook's previous (retiring) credential.
 * Returns { state, value?, expiresAt? }. Only state 'active' is ever accepted.
 * States: off, active, missing_expiry, missing_value, invalid_expiry,
 *         invalid_start, not_started, invalid_window, expired, expiry_too_far, same_as_current, shared_with_other_webhook.
 */
export function resolvePrevious(envVarName, { env = process.env, now = Date.now(), peers = WEBHOOK_SECRET_NAMES } = {}) {
  const rawValue = env[envVarName + PREVIOUS_SUFFIX];
  const rawExpiry = env[envVarName + PREVIOUS_EXPIRES_SUFFIX];
  const hasValue = typeof rawValue === 'string' && rawValue.trim() !== '';
  const hasExpiry = typeof rawExpiry === 'string' && rawExpiry.trim() !== '';

  if (!hasValue && !hasExpiry) return { state: 'off' };
  if (!hasValue) return { state: 'missing_value' };
  if (!hasExpiry) return { state: 'missing_expiry' };

  const expiryText = rawExpiry.trim();
  const expiresAt = parseRotationTime(expiryText);
  if (!Number.isFinite(expiresAt)) return { state: 'invalid_expiry' };
  if (expiresAt <= now) return { state: 'expired', value: rawValue, expiresAt };
  // Validate the configured duration independently of request time and restarts.
  const startText = env[envVarName + '_PREVIOUS_STARTED_AT']?.trim();
  const startedAt = parseRotationTime(startText || '');
  if (!Number.isFinite(startedAt)) return { state: 'invalid_start' };
  if (expiresAt <= startedAt) return { state: 'invalid_window' };
  if (expiresAt - startedAt > MAX_OVERLAP_MS) return { state: 'expiry_too_far' };
  if (now < startedAt) return { state: 'not_started' };

  const current = env[envVarName];
  if (typeof current === 'string' && rawValue === current) return { state: 'same_as_current' };
  if (peerValues(envVarName, env, peers).some((v) => v === rawValue)) {
    return { state: 'shared_with_other_webhook' };
  }
  return { state: 'active', value: rawValue, expiresAt };
}

/**
 * Express middleware: authenticate the X-Webhook-Secret header against the
 * named webhook's own credentials. Settings are read on every request, so a
 * change takes effect as soon as the process sees it.
 *
 * options (for tests): env, now() clock, logger, peers.
 */
export function requireSharedSecret(envVarName, options = {}) {
  const env = options.env || process.env;
  const clock = options.now || Date.now;
  const logger = options.logger || console;
  const peers = options.peers || WEBHOOK_SECRET_NAMES;
  const reported = new Set();

  // Configuration problems are logged once per state, not on every request.
  const reportOnce = (key, message) => {
    if (reported.has(key)) return;
    reported.add(key);
    logger.warn(message);
  };

  return (req, res, next) => {
    const current = env[envVarName];
    if (!current) {
      logger.error(`${envVarName} is not configured on the server.`);
      return res.status(500).json({ error: 'Sync endpoint is not configured.' });
    }

    // A credential shared with another webhook cannot be refused here without
    // breaking existing traffic, so it is reported (names only) for the
    // operator to rotate. Rotation itself never creates such a value: a shared
    // previous credential is refused below.
    const sharedWith = peers.filter((p) => p !== envVarName && env[p] === current);
    if (sharedWith.length) {
      reportOnce(`shared:${sharedWith.join(',')}`,
        `[webhook-auth] ${envVarName} has the same value as ${sharedWith.join(', ')}. Shared credential rejected. Give each webhook its own secret.`);
    }

    const provided = req.get(HEADER);
    const problem = providedProblem(provided, current.length);
    if (problem) {
      logger.warn(`[webhook-auth] ${envVarName}: rejected (${problem} credential).`);
      return res.status(401).json({ error: 'Unauthorized.' });
    }

    const now = clock();
    const previous = resolvePrevious(envVarName, { env, now, peers });
    // 'expired' is reported per request below only when it is actually used;
    // 'same_as_current' is harmless (e.g. right after promoting the new value).
    if (!['off', 'active', 'expired', 'same_as_current'].includes(previous.state)) {
      reportOnce(`previous:${previous.state}`,
        `[webhook-auth] ${envVarName}${PREVIOUS_SUFFIX} is not accepted (${previous.state}).`);
    }

    // Both comparisons always run, so timing does not show which slot matched.
    const matchesCurrent = secretsEqual(provided, current);
    const candidate = previous.state === 'active' || previous.state === 'expired' ? previous.value : current;
    const matchesCandidate = secretsEqual(provided, candidate);

    if (matchesCurrent && sharedWith.length === 0) return next();

    if (matchesCandidate && previous.state === 'active') {
      logger.warn(`[webhook-auth] ${envVarName}: accepted the previous credential; overlap ends ${new Date(previous.expiresAt).toISOString()}. Update the sender to the current credential.`);
      return next();
    }

    const reason = matchesCandidate && previous.state === 'expired' ? 'expired previous credential' : 'incorrect credential';
    logger.warn(`[webhook-auth] ${envVarName}: rejected (${reason}).`);
    return res.status(401).json({ error: 'Unauthorized.' });
  };
}
