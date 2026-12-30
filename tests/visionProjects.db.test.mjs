// Runs vision_projects_setup.sql in real Postgres (PGlite) with Supabase-style
// roles and default grants, then proves by switching roles that:
//   * browser roles (anon, authenticated) can neither read nor write anything,
//   * every project write goes through ra_project_save and lands in history,
//   * history is append-only, stale edits are rejected, bad input is refused,
//   * the JS data layer (server/utils/visionProjects.js) works against it,
//   * the rollback removes everything cleanly.
// Optional: VISION_SEED_FILE=<path to the private seed> also loads and checks
// the real seed data (the seed itself is never committed).
//
// Run: npm run test:vision-db
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { createProject, updateProject, saveVision, todayIn, enrichProject, listHistory, loadOverview } from '../server/utils/visionProjects.js';
import { createQueue, createSupabaseLike } from './helpers/pgliteSupabase.mjs';

const SETUP = fs.readFileSync(new URL('../vision_projects_setup.sql', import.meta.url), 'utf8');
const ROLLBACK = fs.readFileSync(new URL('../vision_projects_rollback.sql', import.meta.url), 'utf8');
const VERIFY = fs.readFileSync(new URL('../vision_projects_verify.sql', import.meta.url), 'utf8');
const PATCH = fs.readFileSync(new URL('../vision_projects_patch_conflict_code.sql', import.meta.url), 'utf8');
const ADMIN_ID = '00000000-0000-0000-0000-00000000000a';
let db;

async function as(role, sql, params = []) {
  await db.exec(`set role ${role}`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec('reset role');
  }
}
async function denied(role, sql, params = []) {
  await assert.rejects(() => as(role, sql, params), /permission denied/i, `${role} should be denied: ${sql}`);
}

// Supabase-like client over PGlite (service_role), shared with the local preview.
let client;

const save = (id, version, changes, label = 'admin@example.test', note = null) =>
  as('service_role', 'select * from public.ra_project_save($1, $2, $3::jsonb, $4, $5, $6)', [id, version, JSON.stringify(changes), ADMIN_ID, label, note]);

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    -- Supabase default: new objects in public are granted to the API roles.
    alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
  `);
  await db.exec(SETUP);
  client = createSupabaseLike(createQueue(db));
});

test('browser roles cannot read, write or call anything', async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const t of ['ra_projects', 'ra_project_history', 'ra_vision', 'ra_vision_history']) {
      await denied(role, `select * from public.${t}`);
    }
    await denied(role, `insert into public.ra_projects (title, created_by_label, updated_by_label) values ('x', 'x', 'x')`);
    await denied(role, `select public.ra_project_save(null, null, '{"title":"x"}', null, 'x', null)`);
    await denied(role, `select public.ra_vision_save('{}', null, 'x', null)`);
  }
});

test('RLS is enabled on every table', async () => {
  const r = await db.query(`select relname, relrowsecurity from pg_class where relname in ('ra_projects','ra_project_history','ra_vision','ra_vision_history')`);
  assert.equal(r.rows.length, 4);
  for (const row of r.rows) assert.equal(row.relrowsecurity, true, row.relname);
});

test('direct writes are refused even for the server role, so history cannot be skipped', async () => {
  await assert.rejects(
    () => as('service_role', `insert into public.ra_projects (title, created_by_label, updated_by_label) values ('x', 'x', 'x')`),
    /use the save function/,
  );
  const p = (await save(null, null, { title: 'Direct write probe' })).rows[0];
  await assert.rejects(() => as('service_role', `update public.ra_projects set status = 'completed' where id = $1`, [p.id]), /use the save function|permission denied/);
  await assert.rejects(() => as('service_role', `delete from public.ra_projects where id = $1`, [p.id]), /use the save function|permission denied/);
});

test('create records ONE dated "created" history entry with the actor', async () => {
  const p = (await save(null, null, { title: 'Example project A', target_deadline: '2027-04-17' }, 'admin@example.test', 'From the email')).rows[0];
  assert.equal(p.status, 'unconfirmed');
  assert.equal(p.deadline_status, 'target');
  assert.equal(p.version, 1);
  const h = (await as('service_role', 'select * from public.ra_project_history where project_id = $1 order by id', [p.id])).rows;
  assert.equal(h[0].change_type, 'created');
  assert.equal(h[0].changed_by_label, 'admin@example.test');
  assert.equal(h[0].changed_by, ADMIN_ID);
  assert.equal(h[0].note, 'From the email');
  assert.ok(h[0].changed_at instanceof Date);
  assert.equal(h.length, 1, 'no per-field rows for the initial values');
  // The initial values are kept on the project record itself.
  const row = (await as('service_role', 'select target_deadline, source from public.ra_projects where id = $1', [p.id])).rows[0];
  assert.equal(row.target_deadline.toISOString().slice(0, 10), '2027-04-17');
});

test('update records one history row per changed field, with old and new values', async () => {
  const p = (await save(null, null, { title: 'Example project (original goal)', target_deadline: '2027-04-02' })).rows[0];
  const u = (await save(p.id, 1, { title: 'Example project (revised goal)', deadline_status: 'pending_review', status: 'in_progress', owner: '' }, 'Claude (requested by Alex)', 'Goal changed')).rows[0];
  assert.equal(u.version, 2);
  assert.equal(u.owner, null);
  const h = (await as('service_role', `select field, old_value, new_value, note, changed_by_label from public.ra_project_history where project_id = $1 and change_type = 'updated' order by field`, [p.id])).rows;
  const byField = Object.fromEntries(h.map((x) => [x.field, x]));
  assert.equal(byField.title.old_value, 'Example project (original goal)');
  assert.equal(byField.title.new_value, 'Example project (revised goal)');
  assert.equal(byField.title.changed_by_label, 'Claude (requested by Alex)');
  assert.equal(byField.deadline_status.old_value, 'target');
  assert.equal(byField.status.new_value, 'in_progress');
  assert.equal(byField.owner, undefined, 'unchanged owner (null -> blank) is not recorded');

  // No-op update does not bump the version; a note alone is recorded as a note.
  const same = (await save(p.id, 2, { status: 'in_progress' })).rows[0];
  assert.equal(same.version, 2);
  await save(p.id, 2, {}, 'admin@example.test', 'Checked, still on track');
  const notes = (await as('service_role', `select note from public.ra_project_history where project_id = $1 and change_type = 'note'`, [p.id])).rows;
  assert.deepEqual(notes.map((n) => n.note), ['Checked, still on track']);
});

test('stale edits are rejected instead of overwriting', async () => {
  const p = (await save(null, null, { title: 'Example project B', target_deadline: '2027-04-10' })).rows[0];
  await save(p.id, 1, { owner: 'Alex' });
  await assert.rejects(() => save(p.id, 1, { owner: 'Sam' }), /version_conflict/);
  await assert.rejects(() => save(p.id, null, { owner: 'Sam' }), /version_conflict/);
  // PostgREST automatically retries 40001/40P01, which turned a conflict into a gateway timeout
  // on real Supabase. The conflict must use a code that is never retried.
  await assert.rejects(() => save(p.id, 1, { owner: 'Sam' }), (e) => e.code === 'P0001' && /version_conflict/.test(e.message));
  const cur = (await as('service_role', 'select owner, version from public.ra_projects where id = $1', [p.id])).rows[0];
  assert.deepEqual(cur, { owner: 'Alex', version: 2 });
});

test('invalid input is refused', async () => {
  const p = (await save(null, null, { title: 'Validation probe' })).rows[0];
  await assert.rejects(() => save(p.id, 1, { version: 9 }), /cannot be changed/);
  await assert.rejects(() => save(p.id, 1, { status: 'done' }), /check constraint/);
  await assert.rejects(() => save(p.id, 1, { status: '' }), /status is required/);
  await assert.rejects(() => save(p.id, 1, { title: ' ' }), /title is required/);
  await assert.rejects(() => save(p.id, 1, { deadline_status: 'target' }), /check constraint/);
  await assert.rejects(() => save(p.id, 1, { target_deadline: 'not a date' }), /invalid input syntax|date/i);
  await assert.rejects(() => save(p.id, 1, { owner: 'Alex' }, '  '), /actor label is required/);
  await assert.rejects(() => save('00000000-0000-0000-0000-000000000999', 1, { owner: 'Alex' }), /project not found/);
});

test('clearing the deadline makes a project unscheduled, and setting one schedules it', async () => {
  const p = (await save(null, null, { title: 'Schedule probe', target_deadline: '2027-04-20' })).rows[0];
  const a = (await save(p.id, 1, { target_deadline: null })).rows[0];
  assert.equal(a.deadline_status, 'unscheduled');
  const b = (await save(p.id, 2, { target_deadline: '2027-02-01' })).rows[0];
  assert.equal(b.deadline_status, 'target');
});

test('history is append-only for every role', async () => {
  for (const role of ['service_role', 'postgres']) {
    const run = role === 'postgres' ? (sql) => db.query(sql) : (sql) => as(role, sql);
    await assert.rejects(() => run(`update public.ra_project_history set note = 'x'`), /append-only|permission denied/);
    await assert.rejects(() => run(`delete from public.ra_project_history`), /append-only|permission denied/);
    await assert.rejects(() => run(`truncate public.ra_project_history`), /append-only|permission denied/);
    await assert.rejects(() => run(`delete from public.ra_vision_history`), /append-only|permission denied/);
  }
});

test('vision save keeps the previous version in history', async () => {
  await as('service_role', `select public.ra_vision_save('{"summary":"v1"}', null, 'Seed', null)`);
  await as('service_role', `select public.ra_vision_save('{"summary":"v2"}', $1, 'admin@example.test', 'Edited')`, [ADMIN_ID]);
  const v = (await as('service_role', 'select content, updated_by_label from public.ra_vision')).rows;
  assert.deepEqual(v, [{ content: { summary: 'v2' }, updated_by_label: 'admin@example.test' }]);
  const h = (await as('service_role', 'select previous_content, new_content from public.ra_vision_history order by id')).rows;
  assert.deepEqual(h.at(-1), { previous_content: { summary: 'v1' }, new_content: { summary: 'v2' } });
  await assert.rejects(() => as('service_role', `select public.ra_vision_save('[1]', null, 'x', null)`), /must be an object/);
});

test('JS data layer writes through the same path (create, update, conflict, validation)', async () => {
  const actor = { id: ADMIN_ID, label: 'admin@example.test' };
  const p = await createProject(client, { changes: { title: 'Example project C', target_deadline: '2027-04-20' }, actor });
  assert.equal(p.version, 1);
  const u = await updateProject(client, { id: p.id, expectedVersion: 1, changes: { owner: 'Alex', next_action: 'Write the plan' }, actor });
  assert.equal(u.owner, 'Alex');
  await assert.rejects(
    () => updateProject(client, { id: p.id, expectedVersion: 1, changes: { owner: 'Sam' }, actor }),
    (e) => e.name === 'ConflictError',
  );
  await assert.rejects(
    () => updateProject(client, { id: p.id, expectedVersion: 2, changes: { deadline_status: 'unscheduled' }, actor }),
    (e) => e.name === 'ValidationError',
  );
  await assert.rejects(() => updateProject(client, { id: p.id, expectedVersion: 2, changes: {}, actor }), /nothing to change/);
  await saveVision(client, { content: { summary: 'v3' }, actor });
});

// The seed's content is private, so only generic rules are checked here.
// Content-specific checks live next to the private seed (VISION_SEED_CHECKS,
// a module exporting `default async function (db, helpers)`).
test('private seed loads and follows the rules (only when VISION_SEED_FILE is set)', { skip: !process.env.VISION_SEED_FILE }, async () => {
  const seedSql = fs.readFileSync(process.env.VISION_SEED_FILE, 'utf8');
  const seedDb = new PGlite();
  await seedDb.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;`);
  await seedDb.exec(SETUP);
  await seedDb.exec(seedSql);
  const projects = (await seedDb.query('select * from public.ra_projects')).rows;
  assert.ok(projects.length > 0);
  assert.equal(projects.filter((p) => p.status === 'completed').length, 0, 'nothing is marked completed (confirmed)');
  const history = (await seedDb.query('select count(*)::int n from public.ra_project_history')).rows[0].n;
  assert.ok(history >= projects.length, 'every seeded project has history');
  assert.equal((await seedDb.query('select count(*)::int n from public.ra_vision')).rows[0].n, 1);
  if (process.env.VISION_SEED_CHECKS) {
    const { pathToFileURL } = await import('node:url');
    const { default: check } = await import(pathToFileURL(process.env.VISION_SEED_CHECKS).href);
    await check(seedDb, { assert, todayIn, enrichProject });
  }
  await assert.rejects(() => seedDb.exec(seedSql), /already has data/);
});

test('visible history hides display-order changes but the database keeps them', async () => {
  const p = (await save(null, null, { title: 'Order probe', source: 'Example source', sort_order: 5 })).rows[0];
  await save(p.id, 1, { sort_order: 99 }, 'admin@example.test');
  await save(p.id, 2, { owner: 'Alex' }, 'admin@example.test', 'Assigned');

  const stored = (await as('service_role', 'select change_type, field from public.ra_project_history where project_id = $1 order by id', [p.id])).rows;
  assert.deepEqual(stored, [
    { change_type: 'created', field: null },
    { change_type: 'updated', field: 'sort_order' },
    { change_type: 'updated', field: 'owner' },
  ], 'complete audit trail in the database');

  const visible = await listHistory(client, { projectId: p.id });
  assert.deepEqual(visible.map((h) => [h.change_type, h.field]), [['updated', 'owner'], ['created', null]]);
  assert.equal(visible[1].new_value, 'Order probe');
  assert.equal(visible[1].project_title, 'Order probe');
  assert.equal(visible[0].note, 'Assigned');

  const all = await listHistory(client, { limit: 500 });
  assert.ok(all.length > 0 && all.every((h) => h.field !== 'sort_order'), 'no display-order rows in the full feed');

  const overview = await loadOverview(client);
  const probe = overview.projects.find((x) => x.id === p.id);
  assert.equal(probe.source, 'Example source', 'source stays on the project record');
  assert.equal(probe.sort_order, 99);
});

test('read-only verification script passes on the migration and catches an exposure', async () => {
  const rows = (await db.query(VERIFY)).rows;
  assert.ok(rows.length >= 30, `expected all checks, got ${rows.length}`);
  assert.deepEqual(rows.filter((r) => !r.ok).map((r) => r.check_name), []);

  // Simulate a mistake: a grant to the browser role. The script must flag it.
  await db.exec('grant select on public.ra_projects to anon');
  try {
    const failed = (await db.query(VERIFY)).rows.filter((r) => !r.ok).map((r) => r.check_name);
    assert.deepEqual(failed, ['no anon privileges on ra_projects']);
  } finally {
    await db.exec('revoke select on public.ra_projects from anon');
  }
  assert.ok((await db.query(VERIFY)).rows.every((r) => r.ok));
});

test('no error raised by the migration functions uses a SQLSTATE that PostgREST retries', () => {
  const codes = [...SETUP.matchAll(/errcode\s*=\s*'([0-9A-Z]{5})'/g)].map((m) => m[1]);
  assert.ok(codes.length > 0);
  assert.deepEqual(codes.filter((c) => c === '40001' || c === '40P01'), []);
});

test('conflict-code patch keeps ra_project_save identical to the migration and leaves data alone', async () => {
  const fp = async () => (await db.query("select md5(replace(prosrc, chr(13), '')) h from pg_proc where proname = 'ra_project_save'")).rows[0].h;
  const data = async () => JSON.stringify((await db.query('select (select count(*) from public.ra_projects)::int p, (select count(*) from public.ra_project_history)::int h')).rows[0]);
  const [f0, d0] = [await fp(), await data()];
  await db.exec(PATCH);
  assert.equal(await fp(), f0, 'patch body differs from vision_projects_setup.sql');
  assert.equal(await data(), d0);
  assert.ok((await db.query(VERIFY)).rows.every((r) => r.ok));
});

test('rollback removes everything it created', async () => {
  await db.exec(ROLLBACK);
  const r = await db.query(`select count(*)::int n from pg_class where relname like 'ra\\_%' and relkind = 'r'`);
  assert.equal(r.rows[0].n, 0);
  const f = await db.query(`select count(*)::int n from pg_proc where proname like 'ra\\_%'`);
  assert.equal(f.rows[0].n, 0);
});
