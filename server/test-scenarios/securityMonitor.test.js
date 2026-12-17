// Backend security monitor: hourly + startup schedule, private alerts with
// duplicate prevention, anon-key-only, and no findings in logs.
// Fake network, fake email and fake clock; nothing external is contacted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSecurityMonitor, HOUR_MS, STARTUP_DELAY_MS, REMINDER_MS } from '../security/securityMonitor.js';
import { TABLES } from '../security/exposureCheck.js';

const jwt = (role) => ['e30', Buffer.from(JSON.stringify({ role })).toString('base64url'), 'sig'].join('.');
const ANON = jwt('anon');

function harness({ key = ANON, to = 'owner@example.test' } = {}) {
  let t = 1_000_000;
  let exposedTables = new Set();
  let failNextSend = 0;
  const sent = [];
  const logs = [];
  let fetches = 0;
  const fetchImpl = async (url) => {
    fetches++;
    const table = url.split('/rest/v1/')[1].split('?')[0];
    const exposed = exposedTables.has(table);
    return { status: exposed ? 200 : 401, headers: { get: () => (exposed ? '*/0' : null) } };
  };
  const sendEmail = async (msg) => {
    if (failNextSend > 0) { failNextSend--; return { success: false }; }
    sent.push(msg);
    return { success: true };
  };
  const env = { SUPABASE_URL: 'https://db.example.test', SUPABASE_ANON_KEY: key, SECURITY_ALERT_TO: to };
  const mon = createSecurityMonitor({ env, fetchImpl, sendEmail, now: () => t, log: (m) => logs.push(m) });
  return {
    mon, sent, logs, env,
    get fetches() { return fetches; },
    advance: (ms) => { t += ms; },
    expose: (...names) => { exposedTables = new Set(names); },
    failSends: (n) => { failNextSend = n; },
  };
}

test('passing checks send no email', async () => {
  const h = harness();
  assert.deepEqual(await h.mon.runOnce(), { ok: true, sent: null });
  assert.equal(h.sent.length, 0);
  assert.equal(h.fetches, TABLES.length);
});

test('alerts on a new problem, stays quiet while unchanged, reminds after 24h, alerts on change, reports resolution once', async () => {
  const h = harness();
  await h.mon.runOnce();
  h.expose('shipments'); // a privilege granted on a table (even an empty one)
  assert.equal((await h.mon.runOnce()).sent, 'alert');
  h.advance(HOUR_MS);
  assert.equal((await h.mon.runOnce()).sent, null, 'same problem an hour later: no duplicate');
  h.advance(REMINDER_MS);
  assert.equal((await h.mon.runOnce()).sent, 'reminder');
  h.advance(HOUR_MS);
  h.expose('shipments', 'quotes');
  assert.equal((await h.mon.runOnce()).sent, 'alert', 'a different problem alerts immediately');
  h.expose();
  assert.equal((await h.mon.runOnce()).sent, 'resolved');
  assert.equal((await h.mon.runOnce()).sent, null);
  assert.deepEqual(h.sent.map((m) => m.subject), [
    '[Road America] Security check FAILED: action needed',
    '[Road America] Security check STILL FAILING: action needed',
    '[Road America] Security check FAILED: action needed',
    '[Road America] Security check passing again',
  ]);
  assert.match(h.sent[0].html, /shipments \[locked\]: EXPOSED/);
  assert.deepEqual(h.sent[0].to, ['owner@example.test']);
});

test('if the alert email fails to send, the next hourly run tries again', async () => {
  const h = harness();
  h.expose('profiles');
  h.failSends(1);
  assert.equal((await h.mon.runOnce()).sent, 'alert-failed');
  h.advance(HOUR_MS);
  assert.equal((await h.mon.runOnce()).sent, 'alert');
  assert.equal(h.sent.length, 1);
});

test('logs never contain findings, table names or the key', async () => {
  const h = harness();
  h.expose('quotes', 'business_inquiries');
  await h.mon.runOnce();
  const all = h.logs.join('\n');
  for (const t of TABLES) assert.ok(!all.includes(t), `log mentions ${t}`);
  assert.ok(!all.includes(ANON));
  assert.match(all, /check: FAIL \(details sent privately\)/);
});

test('refuses to run with anything but the public anon key (never the service-role key)', async () => {
  for (const key of [jwt('service_role'), 'not-a-jwt', '']) {
    const h = harness({ key });
    const r = await h.mon.runOnce();
    assert.equal(r.ok, false);
    assert.equal(h.fetches, 0, 'no requests made with a non-anon key');
  }
});

test('without SECURITY_ALERT_TO nothing is sent and the log says so (no details)', async () => {
  const h = harness({ to: '' });
  h.expose('quotes');
  await h.mon.runOnce();
  assert.equal(h.sent.length, 0);
  assert.ok(h.logs.some((l) => /not configured/.test(l)));
});

test('schedule: one check about a minute after startup, then hourly; can be disabled', () => {
  const h = harness();
  const timers = [];
  const handle = h.mon.start({
    setTimeoutImpl: (fn, ms) => { timers.push(['timeout', ms]); return { unref() {} }; },
    setIntervalImpl: (fn, ms) => { timers.push(['interval', ms]); return { unref() {} }; },
  });
  assert.ok(handle);
  assert.deepEqual(timers, [['timeout', STARTUP_DELAY_MS], ['interval', HOUR_MS]]);
  h.env.SECURITY_MONITOR_DISABLED = 'true';
  assert.equal(h.mon.start({ setTimeoutImpl: () => assert.fail(), setIntervalImpl: () => assert.fail() }), null);
});

test('overlapping runs are skipped', async () => {
  const h = harness();
  const [a, b] = await Promise.all([h.mon.runOnce(), h.mon.runOnce()]);
  assert.ok((a === null) !== (b === null), 'exactly one of two simultaneous runs executes');
});
