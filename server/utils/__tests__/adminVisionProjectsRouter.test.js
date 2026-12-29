import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createAdminVisionProjectsRouter } from '../../routes/adminVisionProjectsRouter.js';

const PID = '11111111-1111-4111-8111-111111111111';
const project = {
  id: PID, title: 'Example project A', owner: null, status: 'unconfirmed', deadline_status: 'target',
  target_deadline: '2027-04-17', version: 3, sort_order: 0, created_at: '2026-12-28T00:00:00Z',
};

function fakeDb({ rpcError = null } = {}) {
  const calls = [];
  const single = async () => ({ data: project, error: null });
  const listQuery = { order: () => listQuery, then: (r) => r({ data: [project], error: null }) };
  return {
    calls,
    from: (table) => ({
      select: () => {
        if (table === 'ra_vision') return { eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) };
        if (table === 'ra_projects') return { eq: () => ({ maybeSingle: single }), order: () => listQuery };
        throw new Error(`unexpected table ${table}`);
      },
    }),
    rpc: async (name, params) => {
      calls.push({ name, params });
      return rpcError ? { data: null, error: rpcError } : { data: project, error: null };
    },
  };
}

async function withServer(db, fn) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 'admin-uuid', email: 'admin@example.test' };
    req.userRole = 'admin';
    next();
  });
  app.use('/api/admin/vision-projects', createAdminVisionProjectsRouter(db));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/admin/vision-projects`;
  try {
    await fn(base);
  } finally {
    server.close();
  }
}

const patch = (base, body) =>
  fetch(`${base}/projects/${PID}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('overview responds with indicators and is never cached', async () => {
  await withServer(fakeDb(), async (base) => {
    const res = await fetch(base);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /no-store/);
    const body = await res.json();
    assert.equal(body.projects[0].schedule.state !== undefined, true);
    assert.deepEqual(body.projects[0].reviewFlags.map((f) => f.code), ['owner_missing', 'status_unconfirmed']);
  });
});

test('the recorded actor comes from the session, never from the request body', async () => {
  const db = fakeDb();
  await withServer(db, async (base) => {
    const res = await patch(base, { expectedVersion: 3, changes: { owner: 'Alex' }, actor: { label: 'Someone else' }, p_actor_label: 'x' });
    assert.equal(res.status, 200);
  });
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].params.p_actor_label, 'admin@example.test');
  assert.equal(db.calls[0].params.p_actor_id, 'admin-uuid');
  assert.deepEqual(db.calls[0].params.p_changes, { owner: 'Alex' });
});

test('bad input is a 400 and never reaches the database', async () => {
  const db = fakeDb();
  await withServer(db, async (base) => {
    assert.equal((await patch(base, { expectedVersion: 3, changes: { version: 9 } })).status, 400);
    assert.equal((await patch(base, { expectedVersion: 3, changes: { status: 'done' } })).status, 400);
    assert.equal((await patch(base, { changes: { owner: 'Alex' } })).status, 400);
    assert.equal((await fetch(`${base}/projects/not-a-uuid`, { method: 'PATCH' })).status, 400);
    const created = await fetch(`${base}/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes: {} }) });
    assert.equal(created.status, 400);
  });
  assert.equal(db.calls.length, 0);
});

test('a stale edit is a 409 with a plain explanation', async () => {
  const db = fakeDb({ rpcError: { message: 'version_conflict', code: '40001' } });
  await withServer(db, async (base) => {
    const res = await patch(base, { expectedVersion: 2, changes: { owner: 'Alex' } });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /changed by someone else/);
  });
});

test('unexpected database errors are not leaked to the browser', async () => {
  const db = fakeDb({ rpcError: { message: 'relation "secret_table" does not exist', code: '42P01' } });
  await withServer(db, async (base) => {
    const res = await patch(base, { expectedVersion: 3, changes: { owner: 'Alex' } });
    assert.equal(res.status, 500);
    assert.doesNotMatch(JSON.stringify(await res.json()), /secret_table/);
  });
});
