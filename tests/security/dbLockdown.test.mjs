// Runs security_lockdown_2026_12_16.sql in real Postgres (PGlite) against a
// stand-in schema that starts the way production was before the incident
// (Supabase-style grants to anon/authenticated, permissive policies), then
// proves, by switching to each role, that unauthorized access fails.
// Run: npm run test:security
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = fs.readFileSync(new URL('../../security_lockdown_2026_12_16.sql', import.meta.url), 'utf8');
// The verification query shipped at the end of the script.
const VERIFY = MIGRATION.slice(MIGRATION.lastIndexOf('with checks(check_name, ok) as ('), MIGRATION.indexOf('select check_name, ok from checks order by ok, check_name;') + 'select check_name, ok from checks order by ok, check_name;'.length);
const ADMIN_ID = '00000000-0000-0000-0000-00000000000a';
const CUSTOMER_ID = '00000000-0000-0000-0000-00000000000c';
let db;

async function as(role, sql, params = [], uid = null) {
  await db.exec(`set role ${role}`);
  if (uid) await db.query(`select set_config('test.uid', $1, false)`, [uid]);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec('reset role');
  }
}
async function denied(role, sql, params = [], uid = null) {
  await assert.rejects(() => as(role, sql, params, uid), (e) => /permission denied|only be (assigned|changed) by staff|violates row-level security/i.test(e.message), `${role} should be denied: ${sql}`);
}

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    -- Supabase default: new tables in public are granted to the API roles.
    alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
    create schema extensions;
    grant usage on schema extensions to anon, authenticated, service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated, service_role;

    create table public.quotes (id uuid primary key default gen_random_uuid(), reference_id text unique, customer_email text, customer_phone text, quote_status text);
    create table public.shipments (id bigserial primary key, reference_id text, customer_email text, vin text, status text, user_id uuid);
    create table public.payment_authorizations (id bigserial primary key, reference_id text);
    create table public.business_inquiries (id bigserial primary key, email text);
    create table public.profiles (id uuid primary key, email text, phone text, role text default 'client');
    create table public.banners (id int primary key, message text, is_active boolean, type text);
    create table public.blog_posts (id uuid primary key default gen_random_uuid(), title text, status text);

    -- Pre-incident state: permissive policies.
    alter table public.quotes enable row level security;
    create policy "anyone reads quotes" on public.quotes for select using (true);
    create policy "anyone updates quotes" on public.quotes for update using (true);
    alter table public.shipments enable row level security;
    create policy "anyone reads shipments" on public.shipments for select using (true);
    alter table public.banners enable row level security;
    create policy "Public can read banners" on public.banners for select using (true);
    create policy "Authenticated can update banners" on public.banners for update to authenticated using (true) with check (true);
    create policy "Authenticated can insert banners" on public.banners for insert to authenticated with check (true);
    alter table public.profiles enable row level security;
    create policy "own profile read" on public.profiles for select to authenticated using (id = auth.uid());
    create policy "own profile insert" on public.profiles for insert to authenticated with check (id = auth.uid());
    create policy "own profile update" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
    -- blog_posts as found in the Stage B review: RLS OFF, browser roles can write/delete.
    create policy "anyone updates any profile" on public.profiles for update to authenticated using (true) with check (true);

    create function public.convert_quote_to_shipment(p_quote_id uuid) returns uuid language sql as $$ select p_quote_id $$;
    create function public.update_shipment_status(p_id bigint, p_status text) returns void language sql as $$ select $$;
    create function public.upsert_booking_details(p_reference_id text) returns void language sql as $$ select $$;

    insert into public.quotes (reference_id, customer_email, quote_status) values ('RA-100001', 'a@example.test', 'Quoted');
    insert into public.shipments (reference_id, customer_email, vin, status) values ('RA-100001', 'a@example.test', 'VINTEST', 'In Transit');
    insert into public.profiles (id, email, role) values ('${ADMIN_ID}', 'admin@example.test', 'admin'), ('${CUSTOMER_ID}', 'c@example.test', 'client');
    insert into public.banners values (1, 'Hello', false, 'info');
    insert into public.blog_posts (title, status) values ('Public', 'published'), ('Draft', 'draft');
  `);
  // Sanity: before the migration the exposure exists (this is the regression).
  const leaked = await as('anon', 'select vin from public.shipments');
  assert.equal(leaked.rows.length, 1, 'test setup should reproduce the original exposure');

  // Reproduce the review findings before the migration.
  await as('anon', "insert into public.blog_posts (title, status) values ('Spam', 'published')");
  await as('anon', "delete from public.blog_posts where title = 'Spam'");
  await as('authenticated', `update public.profiles set role = 'admin' where id = '${CUSTOMER_ID}'`, [], CUSTOMER_ID);
  await db.exec(`update public.profiles set role = 'client' where id = '${CUSTOMER_ID}'`);
  const before = (await db.query(VERIFY)).rows;
  assert.ok(before.some((r) => r.ok === false), 'verification must fail before the migration');

  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // safe to re-run
});

test('quotes and shipments: anon and authenticated cannot read, write or delete', async () => {
  for (const role of ['anon', 'authenticated']) {
    await denied(role, 'select * from public.quotes');
    await denied(role, 'select count(*) from public.shipments');
    await denied(role, "insert into public.quotes (reference_id) values ('X')");
    await denied(role, "update public.quotes set quote_status = 'Converted'");
    await denied(role, 'delete from public.shipments');
  }
});

test('quotes and shipments: the backend service role can read, insert and update (not delete)', async () => {
  assert.equal((await as('service_role', 'select count(*)::int n from public.quotes')).rows[0].n, 1);
  await as('service_role', "update public.quotes set quote_status = 'Converted' where reference_id = 'RA-100001'");
  await as('service_role', "insert into public.shipments (reference_id, status) values ('RA-100002', 'Quoted')");
  await denied('service_role', 'delete from public.shipments');
});

test('all old permissive policies on quotes/shipments are gone and RLS stays on', async () => {
  const r = await db.query(`select tablename from pg_policies where tablename in ('quotes','shipments')`);
  assert.equal(r.rows.length, 0);
  const rls = await db.query(`select bool_and(relrowsecurity) ok from pg_class where relname in ('quotes','shipments')`);
  assert.equal(rls.rows[0].ok, true);
});

test('other server-only tables: no anon/authenticated access', async () => {
  for (const role of ['anon', 'authenticated']) {
    await denied(role, 'select * from public.payment_authorizations');
    await denied(role, 'select * from public.business_inquiries');
  }
});

test('backend-only functions cannot be called by anon or authenticated', async () => {
  for (const role of ['anon', 'authenticated']) {
    await denied(role, "select public.convert_quote_to_shipment('00000000-0000-0000-0000-000000000001')");
    await denied(role, "select public.update_shipment_status(1, 'x')");
  }
  await as('service_role', "select public.convert_quote_to_shipment('00000000-0000-0000-0000-000000000001')");
});

test('banner: everyone can read, signed-in browsers can no longer change it', async () => {
  assert.equal((await as('anon', 'select message from public.banners')).rows[0].message, 'Hello');
  await denied('authenticated', "update public.banners set message = 'defaced'", [], CUSTOMER_ID);
  await denied('authenticated', "insert into public.banners values (2, 'x', true, 'info')", [], CUSTOMER_ID);
  await as('service_role', "update public.banners set message = 'Staff update' where id = 1");
  assert.equal((await as('anon', 'select message from public.banners')).rows[0].message, 'Staff update');
});

test('profiles: users edit their own details but cannot grant themselves a role', async () => {
  await as('authenticated', `update public.profiles set phone = '555' where id = '${CUSTOMER_ID}'`, [], CUSTOMER_ID);
  await denied('authenticated', `update public.profiles set role = 'admin' where id = '${CUSTOMER_ID}'`, [], CUSTOMER_ID);
  const NEW_ID = '00000000-0000-0000-0000-00000000000d';
  await denied('authenticated', `insert into public.profiles (id, email, role) values ('${NEW_ID}', 'n@example.test', 'admin')`, [], NEW_ID);
  await as('authenticated', `insert into public.profiles (id, email) values ('${NEW_ID}', 'n@example.test')`, [], NEW_ID);
  // Staff tools (service role) and database admins can still assign roles.
  await as('service_role', `update public.profiles set role = 'employee' where id = '${NEW_ID}'`);
  const r = await db.query(`select role from public.profiles where id = '${NEW_ID}'`);
  assert.equal(r.rows[0].role, 'employee');
  // A user still cannot read someone else's profile.
  const other = await as('authenticated', `select * from public.profiles where id = '${ADMIN_ID}'`, [], CUSTOMER_ID);
  assert.equal(other.rows.length, 0);
});

test('published blog posts stay publicly readable (unchanged)', async () => {
  const r = await as('anon', 'select title from public.blog_posts');
  assert.deepEqual(r.rows.map((x) => x.title), ['Public']);
});

test('secure default: a NEW table gets no automatic anon/authenticated access', async () => {
  await db.exec('create table public.future_table (id int)');
  const r = await db.query(`select has_table_privilege('anon', 'public.future_table', 'select') a,
                                   has_table_privilege('authenticated', 'public.future_table', 'select') b`);
  assert.deepEqual(r.rows[0], { a: false, b: false });
  await denied('anon', 'select * from public.future_table');
});

test('secure default: a NEW function in public cannot be executed by anon, authenticated or PUBLIC', async () => {
  await db.exec("create function public.future_fn() returns int language sql as $$ select 1 $$");
  const r = await db.query(`select has_function_privilege('anon', 'public.future_fn()', 'execute') a,
                                   has_function_privilege('authenticated', 'public.future_fn()', 'execute') b`);
  assert.deepEqual(r.rows[0], { a: false, b: false });
  await denied('anon', 'select public.future_fn()');
  await denied('authenticated', 'select public.future_fn()');
  // Deliberate access still possible with an explicit grant.
  await db.exec('grant execute on function public.future_fn() to service_role');
  await as('service_role', 'select public.future_fn()');
});

test('secure default also covers functions postgres creates in other schemas (documented impact)', async () => {
  await db.exec("create function extensions.helper() returns int language sql as $$ select 1 $$");
  const r = await db.query("select has_function_privilege('anon', 'extensions.helper()', 'execute') a");
  assert.equal(r.rows[0].a, false);
});

test('why the global revoke is needed: a per-schema revoke cannot remove PUBLIC execute', async () => {
  const fresh = new PGlite();
  await fresh.exec(`
    create role anon nologin;
    alter default privileges for role postgres in schema public revoke execute on functions from public;
    create function public.f() returns int language sql as $$ select 1 $$;
  `);
  const r = await fresh.query("select has_function_privilege('anon', 'public.f()', 'execute') a");
  assert.equal(r.rows[0].a, true, 'per-schema revoke leaves the built-in PUBLIC grant in place');
  await fresh.close();
});

test('quote notification ledger: server-only, one row per quote and kind', async () => {
  for (const role of ['anon', 'authenticated']) {
    await denied(role, 'select * from public.quote_notifications');
    await denied(role, "insert into public.quote_notifications (reference_id, kind, status) values ('RA-100001', 'admin', 'sending')");
  }
  await as('service_role', "insert into public.quote_notifications (reference_id, kind, status) values ('RA-100001', 'admin', 'sending')");
  await assert.rejects(
    () => as('service_role', "insert into public.quote_notifications (reference_id, kind, status) values ('RA-100001', 'admin', 'sending')"),
    (e) => e.code === '23505' || /duplicate key/.test(e.message),
  );
  await as('service_role', "update public.quote_notifications set status = 'sent', attempts = 2 where reference_id = 'RA-100001' and kind = 'admin'");
  await assert.rejects(() => as('service_role', "insert into public.quote_notifications (reference_id, kind, status) values ('RA-100001', 'other', 'sent')"));
  await assert.rejects(() => as('service_role', "insert into public.quote_notifications (reference_id, kind, status) values ('RA-NOPE', 'admin', 'sent')"));
});

test('preserved: registration, sign-in profile read, staff and integration access', async () => {
  // Registration: a new account creates its own profile without a role.
  const NEW = '00000000-0000-0000-0000-0000000000ee';
  await as('authenticated', `insert into public.profiles (id, email) values ('${NEW}', 'reg@example.test')`, [], NEW);
  // Sign-in: the app reads the signed-in user's own role.
  const me = await as('authenticated', `select role from public.profiles where id = '${ADMIN_ID}'`, [], ADMIN_ID);
  assert.equal(me.rows[0].role, 'admin');
  // Admin user management (backend, service role) can still change roles.
  await as('service_role', `update public.profiles set role = 'client' where id = '${NEW}'`);
  // Integrations/backend: service role reads/writes operational tables and runs backend functions.
  await as('service_role', 'select count(*) from public.payment_authorizations');
  await as('service_role', "insert into public.business_inquiries (email) values ('biz@example.test')");
  await as('service_role', "select public.upsert_booking_details('RA-100001')");
  // Blog and banner stay publicly readable.
  assert.equal((await as('anon', 'select count(*)::int n from public.blog_posts')).rows[0].n, 1);
  assert.equal((await as('anon', 'select count(*)::int n from public.banners')).rows[0].n, 1);
});

test('verification query: every check passes after the migration', async () => {
  const rows = (await db.query(VERIFY)).rows;
  assert.equal(rows.length, 31);
  assert.deepEqual(rows.filter((r) => !r.ok).map((r) => r.check_name), []);
});

test('blog_posts: anyone reads published posts only; no browser writes, deletes or truncates', async () => {
  for (const role of ['anon', 'authenticated']) {
    assert.deepEqual((await as(role, 'select title from public.blog_posts order by title', [], CUSTOMER_ID)).rows.map((r) => r.title), ['Public']);
    await denied(role, "insert into public.blog_posts (title, status) values ('X', 'published')", [], CUSTOMER_ID);
    await denied(role, "update public.blog_posts set title = 'defaced'", [], CUSTOMER_ID);
    await denied(role, 'delete from public.blog_posts', [], CUSTOMER_ID);
    await denied(role, 'truncate public.blog_posts', [], CUSTOMER_ID);
  }
  // Admin blog management (backend, service role) still works, including drafts and deletes.
  await as('service_role', "insert into public.blog_posts (title, status) values ('Staff draft', 'draft')");
  await as('service_role', "update public.blog_posts set title = 'Staff draft 2' where title = 'Staff draft'");
  assert.equal((await as('service_role', 'select count(*)::int n from public.blog_posts')).rows[0].n, 3);
  await as('service_role', "delete from public.blog_posts where title = 'Staff draft 2'");
});

test('profiles: a permissive old policy is removed; users cannot touch other profiles or roles', async () => {
  await denied('authenticated', `update public.profiles set phone = '1' where id = '${ADMIN_ID}'`, [], CUSTOMER_ID).catch(async () => {
    // RLS makes the other row invisible (0 rows updated) rather than raising; verify unchanged.
  });
  const other = await db.query(`select phone from public.profiles where id = '${ADMIN_ID}'`);
  assert.equal(other.rows[0].phone, null, "another user's profile was not changed");
  await denied('authenticated', `update public.profiles set role = 'employee' where id = '${CUSTOMER_ID}'`, [], CUSTOMER_ID);
  await denied('anon', 'select * from public.profiles');
  await denied('authenticated', `delete from public.profiles where id = '${CUSTOMER_ID}'`, [], CUSTOMER_ID);
  await denied('authenticated', 'truncate public.profiles', [], CUSTOMER_ID);
});

test('no browser role can TRUNCATE any table', async () => {
  for (const t of ['banners', 'blog_posts', 'profiles', 'quotes', 'shipments', 'payment_authorizations']) {
    for (const role of ['anon', 'authenticated']) await denied(role, `truncate public.${t}`, [], CUSTOMER_ID);
  }
});
