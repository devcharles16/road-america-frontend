// The Stage B migration's in-transaction verification gate: any failed or
// NULL check rolls back the WHOLE migration; backend privileges are checked
// one by one. Each case runs in a fresh real Postgres (PGlite).
// Run: npm run test:security
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = fs.readFileSync(new URL('../../security_lockdown_2026_12_16.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const START = 'with checks(check_name, ok) as (values';

async function freshDb() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on tables to anon, authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role;
    create table public.quotes (id uuid primary key default gen_random_uuid(), reference_id text unique);
    create table public.shipments (id bigserial primary key, customer_email text);
    create table public.banners (id int primary key, message text);
    create table public.blog_posts (id uuid primary key default gen_random_uuid(), title text, status text);
    create table public.profiles (id uuid primary key, email text, role text default 'client');
    alter table public.banners enable row level security;
    create policy "Authenticated can update banners" on public.banners for update to authenticated using (true) with check (true);
  `);
  return db;
}
async function state(db) {
  const r = await db.query(`
    select (select relrowsecurity from pg_class where oid = 'public.blog_posts'::regclass) as blog_rls,
           to_regclass('public.quote_notifications') is not null as ledger,
           has_table_privilege('anon', 'public.blog_posts', 'delete') as anon_can_delete_blog,
           (select count(*)::int from pg_policies where tablename = 'banners' and policyname = 'Authenticated can update banners') as old_banner_policy`);
  return r.rows[0];
}
const BEFORE = { blog_rls: false, ledger: false, anon_can_delete_blog: true, old_banner_policy: 1 };

test('the gate and the later re-check query contain exactly the same checks', () => {
  const first = MIGRATION.indexOf(START);
  const last = MIGRATION.lastIndexOf(START);
  assert.ok(first > 0 && last > first, 'two copies expected');
  const body = (i) => MIGRATION.slice(i, MIGRATION.indexOf('select check_name, ok from checks', i));
  assert.equal(body(first), body(last));
  assert.ok(first < MIGRATION.indexOf('\ncommit;\n'), 'gate runs before COMMIT');
});

test('unmodified migration passes the gate and commits', async () => {
  const db = await freshDb();
  await db.exec(MIGRATION);
  const s = await state(db);
  assert.deepEqual(s, { blog_rls: true, ledger: true, anon_can_delete_blog: false, old_banner_policy: 0 });
  await db.close();
});

test('a missing single backend privilege fails the gate even if other privileges exist; everything rolls back', async () => {
  const db = await freshDb();
  const broken = MIGRATION.replace(
    'grant select, insert, update on table public.quotes, public.shipments to service_role;',
    'grant select on table public.quotes, public.shipments to service_role;',
  );
  assert.notEqual(broken, MIGRATION);
  await assert.rejects(() => db.exec(broken), (e) => /verification failed/.test(e.message) && /backend \(service_role\) can INSERT quotes = false/.test(e.message));
  await db.exec('rollback'); // the failed transaction is discarded (as the SQL editor does)
  assert.deepEqual(await state(db), BEFORE, 'nothing changed');
  await db.close();
});

test('a check that evaluates to NULL counts as a failure and rolls back', async () => {
  const db = await freshDb();
  // Without the own-row policies the profiles policy comparison is NULL.
  const broken = MIGRATION
    .replace(/create policy profiles_select_own[\s\S]*?using \(id = auth\.uid\(\)\);\n/, '')
    .replace(/create policy profiles_insert_own[\s\S]*?with check \(id = auth\.uid\(\)\);\n/, '')
    .replace(/create policy profiles_update_own[\s\S]*?with check \(id = auth\.uid\(\)\);\n/, '');
  assert.notEqual(broken, MIGRATION);
  await assert.rejects(() => db.exec(broken), (e) => /verification failed/.test(e.message) && /own-row policies only, no anon, no delete\/truncate = NULL/.test(e.message));
  await db.exec('rollback'); // the failed transaction is discarded (as the SQL editor does)
  assert.deepEqual(await state(db), BEFORE, 'nothing changed');
  await db.close();
});

test('a false check (browser still able to write) fails and rolls back', async () => {
  const db = await freshDb();
  const broken = MIGRATION.replace(
    'revoke all on table public.blog_posts from anon, authenticated, public;\ngrant select on table public.blog_posts to anon, authenticated;',
    'grant select on table public.blog_posts to anon, authenticated;',
  );
  assert.notEqual(broken, MIGRATION);
  await assert.rejects(() => db.exec(broken), (e) => /blog_posts: RLS on, browser read only, published-only policy = false/.test(e.message));
  await db.exec('rollback'); // the failed transaction is discarded (as the SQL editor does)
  assert.deepEqual(await state(db), BEFORE, 'nothing changed');
  await db.close();
});
