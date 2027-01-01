// Webhook secret rotation through the REAL integration router.
//
// Each request uses an empty body. Every endpoint validates its body before
// touching Supabase, Stripe or HubSpot, so:
//   400 = authentication passed (the handler ran and rejected the body);
//   401 = authentication failed (the handler never ran).
// Nothing here contacts any outside service. All values are test-only
// placeholders.
//
// Run: npm run test:payments
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const NAMES = {
  sync: 'HUBSPOT_SYNC_WEBHOOK_SECRET',
  capture: 'HUBSPOT_CAPTURE_WEBHOOK_SECRET',
  tracking: 'HUBSPOT_TRACKING_WEBHOOK_SECRET',
  cancel: 'HUBSPOT_CANCELLATION_WEBHOOK_SECRET',
};
const PATHS = {
  sync: '/api/integrations/hubspot-pricing',
  capture: '/api/integrations/hubspot-capture-request',
  tracking: '/api/integrations/hubspot-tracking-status',
  cancel: '/api/integrations/hubspot-cancellation-request',
};
const CURRENT = {
  sync: 'placeholder-route-sync-current',
  capture: 'placeholder-route-capture-current',
  tracking: 'placeholder-route-tracking-current',
  cancel: 'placeholder-route-cancel-current',
};
const RETIRING = {
  sync: 'placeholder-route-sync-retiring',
  capture: 'placeholder-route-capture-retiring',
  tracking: 'placeholder-route-tracking-retiring',
  cancel: 'placeholder-route-cancel-retiring',
};

function clearRotationEnv() {
  for (const name of Object.values(NAMES)) {
    delete process.env[`${name}_PREVIOUS_STARTED_AT`];
    delete process.env[`${name}_PREVIOUS`];
    delete process.env[`${name}_PREVIOUS_EXPIRES_AT`];
  }
}
function setCurrentEnv() {
  for (const [k, name] of Object.entries(NAMES)) process.env[name] = CURRENT[k];
}

let server;
let base;
const logs = [];
const original = { warn: console.warn, error: console.error };

before(async () => {
  setCurrentEnv();
  const { default: hubspotSyncRouter } = await import('../routes/hubspotSyncRouter.js');
  const app = express();
  app.use(express.json());
  app.use('/api/integrations', hubspotSyncRouter);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  console.warn = (...a) => logs.push(a.map(String).join(' '));
  console.error = (...a) => logs.push(a.map(String).join(' '));
});

after(async () => {
  console.warn = original.warn;
  console.error = original.error;
  await new Promise((resolve) => server.close(resolve));
  clearRotationEnv();
});

beforeEach(() => {
  setCurrentEnv();
  clearRotationEnv();
});

async function post(key, secret) {
  const headers = { 'content-type': 'application/json' };
  if (secret !== undefined) headers['X-Webhook-Secret'] = secret;
  const res = await fetch(base + PATHS[key], { method: 'POST', headers, body: '{}' });
  const text = await res.text();
  return { status: res.status, text };
}

function assertNoSecretsLeaked(responses) {
  const all = [...logs, ...responses.map((r) => r.text)].join('\n');
  for (const v of [...Object.values(CURRENT), ...Object.values(RETIRING)]) {
    assert.ok(!all.includes(v), 'a credential value appeared in a log line or response');
  }
}

describe('existing configuration (no rotation variables)', () => {
  for (const key of Object.keys(NAMES)) {
    test(`${key}: its own current secret passes authentication`, async () => {
      assert.equal((await post(key, CURRENT[key])).status, 400);
    });
    test(`${key}: missing, empty and wrong secrets are rejected`, async () => {
      const rs = [await post(key), await post(key, ''), await post(key, 'placeholder-wrong')];
      for (const r of rs) assert.equal(r.status, 401);
      assertNoSecretsLeaked(rs);
    });
    test(`${key}: every other webhook's secret is rejected`, async () => {
      for (const other of Object.keys(NAMES).filter((o) => o !== key)) {
        assert.equal((await post(key, CURRENT[other])).status, 401, `${key} accepted the ${other} secret`);
      }
    });
  }

  test('an unconfigured secret still returns 500 and never runs the handler', async () => {
    delete process.env[NAMES.capture];
    const r = await post('capture', 'anything');
    assert.equal(r.status, 500);
    assert.match(r.text, /not configured/);
  });
});

describe('independent rotation of one webhook', () => {
  const soon = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

  test('capture: old and new secrets both pass during overlap; other webhooks unaffected', async () => {
    process.env[NAMES.capture] = 'placeholder-route-capture-new';
    process.env[`${NAMES.capture}_PREVIOUS`] = CURRENT.capture;
    process.env[`${NAMES.capture}_PREVIOUS_STARTED_AT`] = new Date(Date.now() - 60000).toISOString();
    process.env[`${NAMES.capture}_PREVIOUS_EXPIRES_AT`] = soon();

    const rs = [await post('capture', 'placeholder-route-capture-new'), await post('capture', CURRENT.capture)];
    assert.deepEqual(rs.map((r) => r.status), [400, 400]);
    for (const other of ['sync', 'tracking', 'cancel']) {
      assert.equal((await post(other, CURRENT[other])).status, 400, `${other} keeps working`);
      assert.equal((await post(other, CURRENT.capture)).status, 401, `${other} rejects the retiring capture secret`);
      assert.equal((await post(other, 'placeholder-route-capture-new')).status, 401, `${other} rejects the new capture secret`);
    }
    assertNoSecretsLeaked(rs);
  });

  test('the retiring secret is rejected once the overlap has expired', async () => {
    process.env[NAMES.sync] = 'placeholder-route-sync-new';
    process.env[`${NAMES.sync}_PREVIOUS`] = CURRENT.sync;
    process.env[`${NAMES.sync}_PREVIOUS_STARTED_AT`] = new Date(Date.now() - 60000).toISOString();
    process.env[`${NAMES.sync}_PREVIOUS_EXPIRES_AT`] = new Date(Date.now() - 1000).toISOString();
    assert.equal((await post('sync', CURRENT.sync)).status, 401);
    assert.equal((await post('sync', 'placeholder-route-sync-new')).status, 400);
  });

  test('revocation: removing the previous variable takes effect on the next request', async () => {
    process.env[NAMES.tracking] = 'placeholder-route-tracking-new';
    process.env[`${NAMES.tracking}_PREVIOUS`] = CURRENT.tracking;
    process.env[`${NAMES.tracking}_PREVIOUS_STARTED_AT`] = new Date(Date.now() - 60000).toISOString();
    process.env[`${NAMES.tracking}_PREVIOUS_EXPIRES_AT`] = soon();
    assert.equal((await post('tracking', CURRENT.tracking)).status, 400);
    delete process.env[`${NAMES.tracking}_PREVIOUS`];
    assert.equal((await post('tracking', CURRENT.tracking)).status, 401);
    assert.equal((await post('tracking', 'placeholder-route-tracking-new')).status, 400);
  });

  test('a previous value without an expiry is never accepted', async () => {
    process.env[NAMES.cancel] = 'placeholder-route-cancel-new';
    process.env[`${NAMES.cancel}_PREVIOUS`] = RETIRING.cancel;
    assert.equal((await post('cancel', RETIRING.cancel)).status, 401);
  });

  test('a previous value copied from another webhook is refused', async () => {
    process.env[`${NAMES.sync}_PREVIOUS`] = CURRENT.capture;
    process.env[`${NAMES.sync}_PREVIOUS_STARTED_AT`] = new Date(Date.now() - 60000).toISOString();
    process.env[`${NAMES.sync}_PREVIOUS_EXPIRES_AT`] = soon();
    assert.equal((await post('sync', CURRENT.capture)).status, 401);
    assert.equal((await post('capture', CURRENT.capture)).status, 400);
  });

  test('duplicate current secrets cannot reach pricing or capture handlers', async () => {
    process.env[NAMES.capture] = CURRENT.sync;
    assert.equal((await post('sync', CURRENT.sync)).status, 401);
    assert.equal((await post('capture', CURRENT.sync)).status, 401);
    assert.equal((await post('tracking', CURRENT.tracking)).status, 400);
    process.env[NAMES.capture] = CURRENT.capture;
    assert.equal((await post('capture', CURRENT.capture)).status, 400);
    assert.equal((await post('sync', CURRENT.sync)).status, 400);
  });

  test('no log line contains a credential value', () => {
    assertNoSecretsLeaked([]);
  });
});
