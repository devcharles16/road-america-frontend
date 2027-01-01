// Unit tests for webhook shared-secret authentication and rotation.
// Mocked req/res, an injected environment, clock and logger: no network,
// database or real process environment. Every value below is a test-only
// placeholder, not a real credential.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  requireSharedSecret,
  resolvePrevious,
  secretsEqual,
  providedProblem,
  WEBHOOK_SECRET_NAMES,
  MAX_OVERLAP_MS,
  MAX_PROVIDED_LENGTH,
} from '../webhookSecrets.js';

const NOW = Date.parse('2027-01-02T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

const SYNC = 'HUBSPOT_SYNC_WEBHOOK_SECRET';
const CAPTURE = 'HUBSPOT_CAPTURE_WEBHOOK_SECRET';
const TRACKING = 'HUBSPOT_TRACKING_WEBHOOK_SECRET';
const CANCEL = 'HUBSPOT_CANCELLATION_WEBHOOK_SECRET';

const V = {
  syncCurrent: 'placeholder-sync-current-0001',
  syncOld: 'placeholder-sync-retiring-0002',
  captureCurrent: 'placeholder-capture-current-0003',
  captureOld: 'placeholder-capture-retiring-0004',
  trackingCurrent: 'placeholder-tracking-current-0005',
  cancelCurrent: 'placeholder-cancel-current-0006',
};
const ALL_VALUES = Object.values(V);

function baseEnv(extra = {}) {
  return {
    [SYNC]: V.syncCurrent,
    [CAPTURE]: V.captureCurrent,
    [TRACKING]: V.trackingCurrent,
    [CANCEL]: V.cancelCurrent,
    ...extra,
  };
}

function makeLogger() {
  const lines = [];
  const rec = (level) => (...args) => lines.push({ level, text: args.map(String).join(' ') });
  return { lines, logger: { error: rec('error'), warn: rec('warn'), info: rec('info'), log: rec('log') } };
}

function call(middleware, provided) {
  const res = {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  const req = { get: (name) => (name === 'X-Webhook-Secret' ? provided : undefined) };
  let nextCalled = false;
  middleware(req, res, () => { nextCalled = true; });
  return { nextCalled, status: res.statusCode, body: res.body };
}

function setup(name, env, now = NOW) {
  const log = makeLogger();
  const mw = requireSharedSecret(name, { env, now: () => now, logger: log.logger });
  return { mw, log };
}

function assertNoSecretsIn(log, results = []) {
  const haystack = [
    ...log.lines.map((l) => l.text),
    ...results.map((r) => JSON.stringify(r.body ?? '')),
  ].join('\n');
  for (const v of ALL_VALUES) assert.ok(!haystack.includes(v), 'a credential value appeared in a log line or response');
}

describe('secretsEqual (constant-time comparison)', () => {
  test('equal strings match', () => assert.equal(secretsEqual('abc-123', 'abc-123'), true));
  test('different strings of the same length do not match', () => assert.equal(secretsEqual('abc-123', 'abc-124'), false));
  test('different lengths do not match and do not throw', () => {
    assert.equal(secretsEqual('short', 'a-much-longer-value'), false);
    assert.equal(secretsEqual('a-much-longer-value', 'short'), false);
  });
  test('non-strings and empty strings never match', () => {
    assert.equal(secretsEqual(undefined, 'x'), false);
    assert.equal(secretsEqual('x', undefined), false);
    assert.equal(secretsEqual('', ''), false);
    assert.equal(secretsEqual(['x'], 'x'), false);
    assert.equal(secretsEqual(Buffer.from('x'), 'x'), false);
  });
  test('uses crypto.timingSafeEqual rather than string operators', async () => {
    const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../webhookSecrets.js', import.meta.url), 'utf8'));
    assert.match(src, /crypto\.timingSafeEqual\(/);
    assert.doesNotMatch(src, /provided\s*!==\s*expected|provided\s*===\s*expected/);
  });
});

describe('providedProblem', () => {
  test('classifies missing, empty, blank, oversized, control-character and non-string values', () => {
    assert.equal(providedProblem(undefined), 'missing');
    assert.equal(providedProblem(null), 'missing');
    assert.equal(providedProblem(''), 'missing');
    assert.equal(providedProblem('   '), 'missing');
    assert.equal(providedProblem('x'.repeat(MAX_PROVIDED_LENGTH + 1)), 'malformed');
    assert.equal(providedProblem('abc\ndef'), 'malformed');
    assert.equal(providedProblem('abc\u0000'), 'malformed');
    assert.equal(providedProblem(['a', 'b']), 'malformed');
    assert.equal(providedProblem(12345), 'malformed');
    assert.equal(providedProblem('placeholder-ok'), null);
  });

  test('backward compatible: a tab is legal, and an existing long secret is never refused by the size limit', () => {
    assert.equal(providedProblem('abc\tdef'), null);
    const long = 'z'.repeat(MAX_PROVIDED_LENGTH + 10);
    assert.equal(providedProblem(long), 'malformed');
    assert.equal(providedProblem(long, long.length), null);
  });
});

describe('backward compatibility with unusual existing secrets', () => {
  test('a configured secret longer than the size limit still authenticates', () => {
    const long = 'placeholder-long-'.padEnd(MAX_PROVIDED_LENGTH + 50, 'q');
    const { mw } = setup(SYNC, baseEnv({ [SYNC]: long }));
    assert.equal(call(mw, long).nextCalled, true);
    assert.equal(call(mw, `${long}q`).status, 401);
  });

  test('a configured secret containing a tab still authenticates', () => {
    const tabbed = 'placeholder\twith-tab';
    const { mw } = setup(SYNC, baseEnv({ [SYNC]: tabbed }));
    assert.equal(call(mw, tabbed).nextCalled, true);
  });
});

describe('normal operation (no rotation variables): unchanged behaviour', () => {
  test('the current credential is accepted', () => {
    const { mw, log } = setup(SYNC, baseEnv());
    const r = call(mw, V.syncCurrent);
    assert.equal(r.nextCalled, true);
    assert.equal(r.status, null);
    assert.equal(log.lines.length, 0, 'normal success logs nothing');
  });

  test('an incorrect credential is rejected with 401 and the existing body', () => {
    const { mw, log } = setup(SYNC, baseEnv());
    const r = call(mw, 'placeholder-wrong-value');
    assert.equal(r.nextCalled, false);
    assert.equal(r.status, 401);
    assert.deepEqual(r.body, { error: 'Unauthorized.' });
    assertNoSecretsIn(log, [r]);
    assert.ok(!log.lines.some((l) => l.text.includes('placeholder-wrong-value')), 'provided values are not logged either');
  });

  for (const [label, provided] of [
    ['missing', undefined], ['empty', ''], ['blank', '   '],
    ['oversized', 'y'.repeat(MAX_PROVIDED_LENGTH + 1)], ['control characters', `${V.syncCurrent}\n`],
    ['non-string', [V.syncCurrent, V.syncCurrent]],
  ]) {
    test(`a ${label} credential is rejected with 401`, () => {
      const { mw, log } = setup(SYNC, baseEnv());
      const r = call(mw, provided);
      assert.equal(r.nextCalled, false);
      assert.equal(r.status, 401);
      assert.deepEqual(r.body, { error: 'Unauthorized.' });
      assertNoSecretsIn(log, [r]);
    });
  }

  test('a prefix or extension of the current credential is rejected', () => {
    const { mw } = setup(SYNC, baseEnv());
    assert.equal(call(mw, V.syncCurrent.slice(0, -1)).status, 401);
    assert.equal(call(mw, `${V.syncCurrent}x`).status, 401);
    assert.equal(call(mw, V.syncCurrent.toUpperCase()).status, 401);
  });

  test('an unconfigured or empty server secret returns the existing 500 and never calls next', () => {
    for (const env of [{}, { [SYNC]: '' }]) {
      const { mw, log } = setup(SYNC, env);
      const r = call(mw, 'anything');
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'Sync endpoint is not configured.' });
      assert.equal(r.nextCalled, false);
      assert.ok(log.lines.some((l) => l.level === 'error' && l.text.includes(SYNC)));
    }
  });

  test('settings are read per request (a changed current value applies without re-creating the middleware)', () => {
    const env = baseEnv();
    const { mw } = setup(SYNC, env);
    assert.equal(call(mw, V.syncCurrent).nextCalled, true);
    env[SYNC] = 'placeholder-sync-rotated-0007';
    assert.equal(call(mw, V.syncCurrent).status, 401);
    assert.equal(call(mw, 'placeholder-sync-rotated-0007').nextCalled, true);
  });
});

describe('credential overlap', () => {
  const overlapEnv = (expiresAt = iso(NOW + 24 * HOUR)) => baseEnv({
    [SYNC]: V.syncCurrent,
    [`${SYNC}_PREVIOUS`]: V.syncOld,
    [`${SYNC}_PREVIOUS_STARTED_AT`]: iso(NOW), [`${SYNC}_PREVIOUS_EXPIRES_AT`]: expiresAt,
  });

  test('both the current and the previous credential are accepted before expiry', () => {
    const { mw, log } = setup(SYNC, overlapEnv());
    const a = call(mw, V.syncCurrent);
    const b = call(mw, V.syncOld);
    assert.equal(a.nextCalled, true);
    assert.equal(b.nextCalled, true);
    assert.ok(log.lines.some((l) => l.text.includes('accepted the previous credential')), 'previous-credential use is logged');
    assertNoSecretsIn(log, [a, b]);
  });

  test('use of the current credential during overlap is not logged as previous', () => {
    const { mw, log } = setup(SYNC, overlapEnv());
    call(mw, V.syncCurrent);
    assert.equal(log.lines.length, 0);
  });

  test('a wrong credential is still rejected during overlap', () => {
    const { mw } = setup(SYNC, overlapEnv());
    assert.equal(call(mw, 'placeholder-wrong-value').status, 401);
  });

  test('accepts timezone offsets in the expiry', () => {
    const { mw } = setup(SYNC, overlapEnv('2027-01-02T14:00:00+01:00')); // 13:00Z, one hour ahead
    assert.equal(call(mw, V.syncOld).nextCalled, true);
  });

  test('the overlap is explicit: a previous value without an expiry is not accepted', () => {
    const env = baseEnv({ [`${SYNC}_PREVIOUS`]: V.syncOld });
    const { mw, log } = setup(SYNC, env);
    assert.equal(call(mw, V.syncOld).status, 401);
    assert.equal(call(mw, V.syncCurrent).nextCalled, true);
    assert.ok(log.lines.some((l) => l.text.includes('missing_expiry')));
    assertNoSecretsIn(log);
  });

  test('an expiry without a previous value changes nothing', () => {
    const env = baseEnv({ [`${SYNC}_PREVIOUS_STARTED_AT`]: iso(NOW), [`${SYNC}_PREVIOUS_EXPIRES_AT`]: iso(NOW + HOUR) });
    const { mw } = setup(SYNC, env);
    assert.equal(call(mw, V.syncCurrent).nextCalled, true);
    assert.equal(resolvePrevious(SYNC, { env, now: NOW }).state, 'missing_value');
  });

  for (const bad of ['2027-01-03', 'tomorrow', '2027-01-03 12:00', '2027-01-03T12:00:00', '1767355200000', '2027-13-45T99:99:99Z', '']) {
    test(`a malformed expiry (${JSON.stringify(bad)}) is never accepted`, () => {
      const { mw } = setup(SYNC, overlapEnv(bad));
      assert.equal(call(mw, V.syncOld).status, 401);
      assert.equal(call(mw, V.syncCurrent).nextCalled, true);
    });
  }

  for (const [label, start, end, at] of [
    ['non-leap February expiry', '2027-02-27T00:00Z', '2027-02-29T12:00Z', '2027-03-01T09:00Z'],
    ['impossible start', '2027-04-31T01:00+02:00', '2027-05-02T00:00Z', '2027-05-01T08:00Z'],
    ['hour rollover', '2027-01-02T00:00Z', '2027-01-02T24:00Z', '2027-01-02T09:00Z'],
  ]) {
    test(`rejects normalized timestamp: ${label}`, () => {
      const env = overlapEnv(end);
      env[`${SYNC}_PREVIOUS_STARTED_AT`] = start;
      const { mw } = setup(SYNC, env, Date.parse(at));
      assert.equal(call(mw, V.syncOld).status, 401);
      assert.equal(call(mw, V.syncCurrent).nextCalled, true);
    });
  }

  test('leap day with a timezone offset crossing midnight is valid', () => {
    const env = overlapEnv('2028-02-29T01:00:00.123+02:00');
    env[`${SYNC}_PREVIOUS_STARTED_AT`] = '2028-02-29T00:00+02:00';
    const { mw } = setup(SYNC, env, Date.parse('2028-02-28T22:30Z'));
    assert.equal(call(mw, V.syncOld).nextCalled, true);
  });

  test('an oversized window stays invalid even after time advances and middleware restarts', () => {
    const env = overlapEnv(iso(NOW + MAX_OVERLAP_MS + HOUR));
    let now = NOW;
    const mw = requireSharedSecret(SYNC, { env, now: () => now, logger: makeLogger().logger });
    for (now of [NOW, NOW + HOUR, NOW + MAX_OVERLAP_MS]) {
      assert.equal(call(mw, V.syncOld).status, 401);
      assert.equal(call(setup(SYNC, env, now).mw, V.syncOld).status, 401);
      assert.equal(call(mw, V.syncCurrent).nextCalled, true);
    }
  });

  test('a valid start is required and the previous secret cannot be used early', () => {
    for (const start of [undefined, '', 'invalid', '2027-01-02T12:00:00', iso(NOW + 1), iso(NOW + 24 * HOUR)]) {
      const env = overlapEnv();
      env[`${SYNC}_PREVIOUS_STARTED_AT`] = start;
      const { mw } = setup(SYNC, env);
      assert.equal(call(mw, V.syncOld).status, 401);
      assert.equal(call(mw, V.syncCurrent).nextCalled, true);
    }
  });

  test(`the overlap is time-limited: an expiry more than ${MAX_OVERLAP_MS / HOUR} hours ahead is refused`, () => {
    const { mw, log } = setup(SYNC, overlapEnv(iso(NOW + MAX_OVERLAP_MS + 1000)));
    assert.equal(call(mw, V.syncOld).status, 401);
    assert.ok(log.lines.some((l) => l.text.includes('expiry_too_far')));
    const atLimit = setup(SYNC, overlapEnv(iso(NOW + MAX_OVERLAP_MS)));
    assert.equal(call(atLimit.mw, V.syncOld).nextCalled, true);
  });

  test('a previous value equal to the current value is harmless and not reported as a problem', () => {
    const env = baseEnv({ [`${SYNC}_PREVIOUS`]: V.syncCurrent, [`${SYNC}_PREVIOUS_STARTED_AT`]: iso(NOW), [`${SYNC}_PREVIOUS_EXPIRES_AT`]: iso(NOW + HOUR) });
    const { mw, log } = setup(SYNC, env);
    assert.equal(call(mw, V.syncCurrent).nextCalled, true);
    assert.equal(log.lines.length, 0);
  });

  test('configuration problems are reported once, not on every request', () => {
    const { mw, log } = setup(SYNC, baseEnv({ [`${SYNC}_PREVIOUS`]: V.syncOld }));
    for (let i = 0; i < 5; i++) call(mw, V.syncCurrent);
    assert.equal(log.lines.filter((l) => l.text.includes('missing_expiry')).length, 1);
  });
});

describe('expiration', () => {
  const env = baseEnv({ [`${SYNC}_PREVIOUS`]: V.syncOld, [`${SYNC}_PREVIOUS_STARTED_AT`]: iso(NOW), [`${SYNC}_PREVIOUS_EXPIRES_AT`]: iso(NOW + HOUR) });

  test('accepted one millisecond before expiry, rejected at and after expiry', () => {
    assert.equal(call(setup(SYNC, env, NOW + HOUR - 1).mw, V.syncOld).nextCalled, true);
    assert.equal(call(setup(SYNC, env, NOW + HOUR).mw, V.syncOld).status, 401);
    assert.equal(call(setup(SYNC, env, NOW + 2 * HOUR).mw, V.syncOld).status, 401);
  });

  test('the same middleware instance stops accepting once the clock passes expiry', () => {
    let now = NOW;
    const log = makeLogger();
    const mw = requireSharedSecret(SYNC, { env, now: () => now, logger: log.logger });
    assert.equal(call(mw, V.syncOld).nextCalled, true);
    now = NOW + HOUR + 1;
    const r = call(mw, V.syncOld);
    assert.equal(r.status, 401);
    assert.ok(log.lines.some((l) => l.text.includes('expired previous credential')), 'an expired previous credential is identified in logs');
    assertNoSecretsIn(log, [r]);
  });

  test('the current credential keeps working after the overlap expires', () => {
    assert.equal(call(setup(SYNC, env, NOW + 3 * HOUR).mw, V.syncCurrent).nextCalled, true);
  });
});

describe('revocation (immediate invalidation)', () => {
  test('deleting the previous variable stops accepting it on the next request', () => {
    const env = baseEnv({ [`${SYNC}_PREVIOUS`]: V.syncOld, [`${SYNC}_PREVIOUS_STARTED_AT`]: iso(NOW), [`${SYNC}_PREVIOUS_EXPIRES_AT`]: iso(NOW + 24 * HOUR) });
    const { mw } = setup(SYNC, env);
    assert.equal(call(mw, V.syncOld).nextCalled, true);
    delete env[`${SYNC}_PREVIOUS`];
    assert.equal(call(mw, V.syncOld).status, 401);
    assert.equal(call(mw, V.syncCurrent).nextCalled, true);
  });

  test('setting the expiry to a past time stops accepting it on the next request', () => {
    const env = baseEnv({ [`${SYNC}_PREVIOUS`]: V.syncOld, [`${SYNC}_PREVIOUS_STARTED_AT`]: iso(NOW), [`${SYNC}_PREVIOUS_EXPIRES_AT`]: iso(NOW + 24 * HOUR) });
    const { mw } = setup(SYNC, env);
    assert.equal(call(mw, V.syncOld).nextCalled, true);
    env[`${SYNC}_PREVIOUS_EXPIRES_AT`] = iso(NOW - 1000);
    assert.equal(call(mw, V.syncOld).status, 401);
  });

  test('replacing a compromised current credential invalidates it immediately (no previous set)', () => {
    const env = baseEnv();
    const { mw } = setup(SYNC, env);
    env[SYNC] = 'placeholder-sync-emergency-0008';
    assert.equal(call(mw, V.syncCurrent).status, 401);
    assert.equal(call(mw, 'placeholder-sync-emergency-0008').nextCalled, true);
  });
});

describe('cross-webhook isolation', () => {
  test('each webhook accepts only its own current credential', () => {
    const env = baseEnv();
    const values = { [SYNC]: V.syncCurrent, [CAPTURE]: V.captureCurrent, [TRACKING]: V.trackingCurrent, [CANCEL]: V.cancelCurrent };
    for (const name of WEBHOOK_SECRET_NAMES) {
      const { mw } = setup(name, env);
      for (const [other, value] of Object.entries(values)) {
        const r = call(mw, value);
        if (other === name) assert.equal(r.nextCalled, true, `${name} accepts its own credential`);
        else assert.equal(r.status, 401, `${name} must reject the ${other} credential`);
      }
    }
  });

  test("one webhook's previous credential never authenticates another webhook", () => {
    const env = baseEnv({ [`${CAPTURE}_PREVIOUS`]: V.captureOld, [`${CAPTURE}_PREVIOUS_STARTED_AT`]: iso(NOW), [`${CAPTURE}_PREVIOUS_EXPIRES_AT`]: iso(NOW + HOUR) });
    assert.equal(call(setup(CAPTURE, env).mw, V.captureOld).nextCalled, true);
    for (const name of [SYNC, TRACKING, CANCEL]) {
      assert.equal(call(setup(name, env).mw, V.captureOld).status, 401, `${name} must reject the capture previous credential`);
    }
  });

  test("a previous credential equal to another webhook's current credential is refused", () => {
    const env = baseEnv({ [`${SYNC}_PREVIOUS`]: V.captureCurrent, [`${SYNC}_PREVIOUS_STARTED_AT`]: iso(NOW), [`${SYNC}_PREVIOUS_EXPIRES_AT`]: iso(NOW + HOUR) });
    const { mw, log } = setup(SYNC, env);
    assert.equal(call(mw, V.captureCurrent).status, 401);
    assert.ok(log.lines.some((l) => l.text.includes('shared_with_other_webhook')));
    assert.equal(call(setup(CAPTURE, env).mw, V.captureCurrent).nextCalled, true, 'capture itself is unaffected');
    assertNoSecretsIn(log);
  });

  test("a previous credential equal to another webhook's previous credential is refused on both", () => {
    const shared = 'placeholder-shared-retiring-0009';
    const env = baseEnv({
      [`${SYNC}_PREVIOUS`]: shared, [`${SYNC}_PREVIOUS_STARTED_AT`]: iso(NOW), [`${SYNC}_PREVIOUS_EXPIRES_AT`]: iso(NOW + HOUR),
      [`${CAPTURE}_PREVIOUS`]: shared, [`${CAPTURE}_PREVIOUS_STARTED_AT`]: iso(NOW), [`${CAPTURE}_PREVIOUS_EXPIRES_AT`]: iso(NOW + HOUR),
    });
    assert.equal(call(setup(SYNC, env).mw, shared).status, 401);
    assert.equal(call(setup(CAPTURE, env).mw, shared).status, 401);
  });

  test('duplicate current credentials are rejected on both routes and reported by name only', () => {
    const env = baseEnv({ [TRACKING]: V.syncCurrent });
    const { mw, log } = setup(SYNC, env);
    assert.equal(call(mw, V.syncCurrent).status, 401);
    assert.equal(call(setup(TRACKING, env).mw, V.syncCurrent).status, 401);
    assert.equal(call(setup(CAPTURE, env).mw, V.captureCurrent).nextCalled, true);
    assert.equal(call(mw, V.syncCurrent).status, 401);
    const warnings = log.lines.filter((l) => l.text.includes('same value as'));
    assert.equal(warnings.length, 1, 'reported once');
    assert.match(warnings[0].text, /HUBSPOT_TRACKING_WEBHOOK_SECRET/);
    assertNoSecretsIn(log);
  });

  test('a collision blocks only the shared value and resolves when settings change', () => {
    const env = baseEnv({
      [TRACKING]: V.syncCurrent,
      [`${SYNC}_PREVIOUS`]: V.syncOld,
      [`${SYNC}_PREVIOUS_STARTED_AT`]: iso(NOW),
      [`${SYNC}_PREVIOUS_EXPIRES_AT`]: iso(NOW + HOUR),
    });
    const { mw } = setup(SYNC, env);
    assert.equal(call(mw, V.syncCurrent).status, 401);
    assert.equal(call(mw, V.syncOld).nextCalled, true);
    env[TRACKING] = V.trackingCurrent;
    assert.equal(call(mw, V.syncCurrent).nextCalled, true);
  });

  test('the registry lists the four webhook secrets, each once', () => {
    assert.deepEqual([...WEBHOOK_SECRET_NAMES].sort(), [CANCEL, CAPTURE, SYNC, TRACKING].sort());
  });
});
