// Validates the exact HTTP requests the server sends to Supabase (PostgREST)
// for Vision & Projects, using the real @supabase/supabase-js client with a
// capturing fetch. No network is used. The expectations are tied to the
// migration itself (function parameter names, foreign key) so a rename on
// either side fails here instead of in production.
//
// This proves request shape and response parsing. It cannot prove how a live
// Supabase instance answers; see the post-migration checks in VISION_PROJECTS.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { createProject, listHistory, loadOverview, saveVision, updateProject, VISIBLE_HISTORY_FILTER } from '../visionProjects.js';

const SQL = fs.readFileSync(new URL('../../../vision_projects_setup.sql', import.meta.url), 'utf8');
const BASE = 'https://example-test.supabase.co';
const KEY = 'test-service-role-key';

function sqlParams(fn) {
  const m = SQL.match(new RegExp(`create or replace function public\\.${fn}\\(([\\s\\S]*?)\\)\\s*returns`, 'i'));
  assert.ok(m, `function ${fn} not found in migration`);
  return m[1].split(',').map((p) => p.trim().split(/\s+/)[0]);
}

function client(respond) {
  const requests = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const req = { method: init.method || 'GET', path: u.pathname, params: u.searchParams, headers, body: init.body ? JSON.parse(init.body) : null };
    requests.push(req);
    const { status = 200, body = [] } = respond(req) ?? {};
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
  const db = createClient(BASE, KEY, { auth: { persistSession: false }, global: { fetch } });
  return { db, requests };
}

test('migration defines the RPC parameters the server sends', () => {
  assert.deepEqual(sqlParams('ra_project_save'), ['p_project_id', 'p_expected_version', 'p_changes', 'p_actor_id', 'p_actor_label', 'p_note']);
  assert.deepEqual(sqlParams('ra_vision_save'), ['p_content', 'p_actor_id', 'p_actor_label', 'p_note']);
  // The history embed ra_projects(title) needs this foreign key to exist.
  assert.match(SQL, /project_id uuid not null references public\.ra_projects\(id\)/);
});

test('history request: embed, visibility filter, order, limit, project filter', async () => {
  const { db, requests } = client(() => ({
    body: [{ id: 7, project_id: 'p1', field: null, change_type: 'created', new_value: 'T', ra_projects: { title: 'T' } }],
  }));
  const rows = await listHistory(db, { projectId: 'p1', limit: 25 });
  const r = requests[0];
  assert.equal(r.method, 'GET');
  assert.equal(r.path, '/rest/v1/ra_project_history');
  assert.equal(r.params.get('select'), 'id,project_id,changed_at,changed_by_label,change_type,field,old_value,new_value,note,ra_projects(title)');
  // PostgREST logical filter: rows with no field, or a field not in the hidden list.
  assert.equal(r.params.get('or'), `(${VISIBLE_HISTORY_FILTER})`);
  assert.equal(r.params.get('or'), '(field.is.null,field.not.in.(sort_order))');
  assert.equal(r.params.get('order'), 'changed_at.desc,id.desc');
  assert.equal(r.params.get('limit'), '25');
  assert.equal(r.params.get('project_id'), 'eq.p1');
  assert.equal(r.headers.apikey, KEY);
  assert.equal(r.headers.authorization, `Bearer ${KEY}`);
  assert.equal(rows[0].project_title, 'T');
  assert.equal('ra_projects' in rows[0], false);
});

test('overview requests: vision row and ordered projects', async () => {
  const { db, requests } = client((req) => {
    if (req.path === '/rest/v1/ra_vision') return { body: [{ content: { summary: 's' }, updated_at: '2026-12-28T00:00:00Z', updated_by_label: 'x' }] };
    return { body: [{ id: 'p1', title: 'A', status: 'unconfirmed', owner: null, deadline_status: 'target', target_deadline: '2027-01-03', sort_order: 0 }] };
  });
  const o = await loadOverview(db, { now: new Date('2026-12-28T17:00:00Z') });
  const vision = requests.find((r) => r.path === '/rest/v1/ra_vision');
  assert.equal(vision.params.get('select'), 'content,updated_at,updated_by_label');
  assert.equal(vision.params.get('id'), 'eq.1');
  const projects = requests.find((r) => r.path === '/rest/v1/ra_projects');
  assert.equal(projects.params.get('select'), '*');
  assert.equal(projects.params.get('order'), 'sort_order.asc,created_at.asc');
  assert.equal(o.vision.content.summary, 's');
  assert.equal(o.projects[0].schedule.state, 'due_soon');
});

test('save calls: POST /rpc with exactly the migration parameter names', async () => {
  const saved = { id: 'p1', version: 2, title: 'A' };
  const { db, requests } = client(() => ({ body: saved }));
  const actor = { id: '00000000-0000-4000-8000-00000000000a', label: 'admin@example.test' };

  const created = await createProject(db, { changes: { title: 'A', target_deadline: '2027-01-03' }, actor, note: 'n' });
  await updateProject(db, { id: 'p1', expectedVersion: 1, changes: { owner: 'Alex' }, actor });
  await saveVision(db, { content: { summary: 's' }, actor });

  const [c, u, v] = requests;
  for (const r of [c, u, v]) assert.equal(r.method, 'POST');
  assert.equal(c.path, '/rest/v1/rpc/ra_project_save');
  assert.equal(v.path, '/rest/v1/rpc/ra_vision_save');
  assert.deepEqual(Object.keys(c.body).sort(), [...sqlParams('ra_project_save')].sort());
  assert.deepEqual(Object.keys(u.body).sort(), [...sqlParams('ra_project_save')].sort());
  assert.deepEqual(Object.keys(v.body).sort(), [...sqlParams('ra_vision_save')].sort());
  assert.deepEqual(c.body, {
    p_project_id: null, p_expected_version: null, p_changes: { title: 'A', target_deadline: '2027-01-03' },
    p_actor_id: actor.id, p_actor_label: actor.label, p_note: 'n',
  });
  assert.deepEqual(u.body.p_changes, { owner: 'Alex' });
  assert.equal(u.body.p_expected_version, 1);
  // A function returning one composite row comes back from PostgREST as an object.
  assert.equal(created.id, 'p1');
});

test('PostgREST errors from the save function map to the right HTTP outcome', async () => {
  const actor = { id: null, label: 'admin@example.test' };
  const cases = [
    [{ code: 'P0001', message: 'version_conflict', details: 'expected version 1, current version 2', hint: null }, 'ConflictError'],
    [{ code: 'P0002', message: 'project not found', details: null, hint: null }, 'NotFoundError'],
    [{ code: '23514', message: 'new row for relation "ra_projects" violates check constraint', details: null, hint: null }, 'ValidationError'],
    [{ code: '22023', message: 'field version cannot be changed', details: null, hint: null }, 'ValidationError'],
  ];
  for (const [err, name] of cases) {
    const { db } = client(() => ({ status: 400, body: err }));
    await assert.rejects(() => updateProject(db, { id: 'p1', expectedVersion: 1, changes: { owner: 'A' }, actor }), (e) => e.name === name, err.code);
  }
});
