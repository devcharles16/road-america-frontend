// journey_events_setup.sql and its rollback in real Postgres (PGlite), against
// Supabase-style default grants. Proves the table is server-only, append-only
// for the backend, idempotent through its dedupe key and constrained to the
// documented values, and that the rollback removes it. No private data.
// Run: npm run test:security
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const SETUP = fs.readFileSync(new URL('../../journey_events_setup.sql', import.meta.url), 'utf8');
const ROLLBACK = fs.readFileSync(new URL('../../journey_events_rollback.sql', import.meta.url), 'utf8');
const VERIFY = SETUP.slice(SETUP.indexOf('with checks(check_name, ok) as ('));
const J = 'a'.repeat(32);
let db;

async function as(role, sql, params = []) {
  await db.exec(`set role ${role}`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec('reset role');
  }
}
const denied = (role, sql, params = []) =>
  assert.rejects(() => as(role, sql, params), /permission denied/i, `${role} must be denied: ${sql}`);
const insertSql = `insert into public.journey_events (journey_id, event, source, channel, package, device, detail, dedupe_key)
  values ($1, $2, 'server', $3, $4, $5, $6::jsonb, $7) on conflict (dedupe_key) do nothing`;

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
  `);
  await db.exec(SETUP);
  await db.exec(SETUP); // safe to run twice
});

test('verification query: every check passes', async () => {
  const { rows } = await db.query(VERIFY);
  assert.ok(rows.length >= 8);
  for (const r of rows) assert.equal(r.ok, true, r.check_name);
});

test('browser roles can neither read nor write', async () => {
  for (const role of ['anon', 'authenticated']) {
    await denied(role, 'select * from public.journey_events');
    await denied(role, insertSql, [J, 'prices_viewed', null, null, null, '{}', `${J}:prices_viewed`]);
  }
});

test('the backend can insert and read, never update', async () => {
  await as('service_role', insertSql, [J, 'quote_submitted', null, null, 'mobile', '{"utm_source":"google"}', `${J}:quote_submitted`]);
  const { rows } = await as('service_role', 'select event, device, detail from public.journey_events where dedupe_key = $1', [`${J}:quote_submitted`]);
  assert.deepEqual(rows, [{ event: 'quote_submitted', device: 'mobile', detail: { utm_source: 'google' } }]);
  await denied('service_role', `update public.journey_events set event = 'x'`);
});

test('dedupe key: a repeated write is ignored, so counts never inflate', async () => {
  for (let i = 0; i < 3; i++) await as('service_role', insertSql, [J, 'pricing_approved', null, null, null, '{}', `${J}:pricing_approved`]);
  const { rows } = await db.query(`select count(*)::int as n from public.journey_events where event = 'pricing_approved'`);
  assert.equal(rows[0].n, 1);
});

test('constraints reject values outside the documented sets', async () => {
  const bad = [
    ['not-hex', 'prices_viewed', null, null, null, '{}', 'k-0000001'],
    [J, 'Bad Event!', null, null, null, '{}', 'k-0000002'],
    [J, 'book_clicked', 'sms', null, null, '{}', 'k-0000003'],
    [J, 'book_clicked', null, 'platinum', null, '{}', 'k-0000004'],
    [J, 'book_clicked', null, null, 'fridge', '{}', 'k-0000005'],
    [J, 'book_clicked', null, null, null, '[1,2]', 'k-0000006'],
    [J, 'book_clicked', null, null, null, JSON.stringify({ big: 'x'.repeat(5000) }), 'k-0000007'],
  ];
  for (const params of bad) await assert.rejects(() => as('service_role', insertSql, params), /violates check constraint/, JSON.stringify(params).slice(0, 60));
});

test('rollback removes the table', async () => {
  const { rows } = await db.query(ROLLBACK.slice(ROLLBACK.indexOf('select to_regclass')));
  assert.equal(rows[0].rolled_back, false, 'before rollback the table exists');
  await db.exec(ROLLBACK.slice(0, ROLLBACK.indexOf('select to_regclass')));
  const after = await db.query(`select to_regclass('public.journey_events') is null as rolled_back`);
  assert.equal(after.rows[0].rolled_back, true);
});
