// The Stage B review query (security_review_queries.sql) runs as one
// statement, returns one table, reports PUBLIC grants that
// information_schema can miss, and classifies accounts with exactly the
// backend's email-verification rule (including NULL timestamps and external
// identities). Real Postgres via PGlite with stand-in Supabase schemas.
// Run: npm run test:security
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const SQL = fs.readFileSync(new URL('../../security_review_queries.sql', import.meta.url), 'utf8');
let rows;

// Backend rule (server/routes/shipmentsRouter.js hasVerifiedEmail), copied for comparison.
function hasVerifiedEmail(user) {
  const email = String(user?.email ?? '').trim().toLowerCase();
  if (!email) return false;
  const sentAt = Date.parse(user?.confirmation_sent_at || '');
  const confirmedAt = Date.parse(user?.email_confirmed_at || '');
  if (Number.isFinite(sentAt) && Number.isFinite(confirmedAt) && confirmedAt >= sentAt) return true;
  return (user.identities || []).some((i) => i && i.provider && i.provider !== 'email' && i.identity_data?.email_verified === true
    && String(i.identity_data?.email ?? '').trim().toLowerCase() === email);
}

const USERS = [
  { id: '00000000-0000-0000-0000-000000000001', email: 'a@x.test', confirmation_sent_at: '2026-01-01T00:00:00Z', email_confirmed_at: '2026-01-01T00:00:05Z', identities: [] }, // verified
  { id: '00000000-0000-0000-0000-000000000002', email: 'b@x.test', confirmation_sent_at: null, email_confirmed_at: '2026-01-01T00:00:00Z', identities: [] }, // auto-confirmed legacy
  { id: '00000000-0000-0000-0000-000000000003', email: 'c@x.test', confirmation_sent_at: '2026-01-01T00:00:00Z', email_confirmed_at: null, identities: [] }, // sent, not confirmed
  { id: '00000000-0000-0000-0000-000000000004', email: 'd@x.test', confirmation_sent_at: null, email_confirmed_at: null, identities: [{ provider: 'google', identity_data: { email: 'D@x.test', email_verified: true } }] }, // provider-verified
  { id: '00000000-0000-0000-0000-000000000005', email: 'e@x.test', confirmation_sent_at: null, email_confirmed_at: '2026-01-01T00:00:00Z', identities: [{ provider: 'google', identity_data: { email: 'e@x.test', email_verified: 'true' } }] }, // string "true": not verified
  { id: '00000000-0000-0000-0000-000000000006', email: null, confirmation_sent_at: '2026-01-01T00:00:00Z', email_confirmed_at: '2026-01-01T00:00:05Z', identities: [] }, // no email
  { id: '00000000-0000-0000-0000-000000000007', email: 'g@x.test', confirmation_sent_at: '2026-01-02T00:00:00Z', email_confirmed_at: '2026-01-01T00:00:00Z', identities: [] }, // confirmed before sent
];

before(async () => {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth; create schema storage;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, confirmation_sent_at timestamptz);
    create table auth.identities (user_id uuid, provider text, identity_data jsonb);
    create table storage.buckets (id text primary key, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text);
    create table public.quotes (id uuid primary key default gen_random_uuid(), reference_id text unique, customer_email text);
    create table public.shipments (id bigserial primary key, customer_email text, user_id uuid);
    create table public.banners (id int primary key, message text);
    create table public.profiles (id uuid primary key, role text);
    -- PUBLIC grant that information_schema.role_table_grants would not attribute to anon:
    grant select on public.banners to public;
    grant select on public.quotes to anon;
    create function public.backend_fn() returns int language sql as $$ select 1 $$;
    insert into storage.buckets values ('public-site', true, null, null);
    insert into storage.objects (bucket_id, name) values ('public-site', 'blog/a.png'), ('public-site', 'blog/b.png');
    insert into public.profiles values ('00000000-0000-0000-0000-0000000000aa', 'admin');
  `);
  for (const u of USERS) {
    await db.query('insert into auth.users values ($1, $2, $3, $4)', [u.id, u.email, u.email_confirmed_at, u.confirmation_sent_at]);
    for (const i of u.identities) await db.query('insert into auth.identities values ($1, $2, $3)', [u.id, i.provider, JSON.stringify(i.identity_data)]);
  }
  // Shipments: linked to unverified (2), unlinked matching unverified (b), unlinked matching verified (a, d).
  await db.exec(`
    insert into public.shipments (customer_email, user_id) values
      ('b@x.test', '00000000-0000-0000-0000-000000000002'),
      ('other@x.test', '00000000-0000-0000-0000-000000000003'),
      (' B@X.test ', null),
      ('a@x.test', null),
      ('d@x.test', null),
      ('nobody@x.test', null);
  `);
  rows = (await db.query(SQL)).rows;
  await db.close();
});

const find = (section, item) => rows.filter((r) => r.section === section && (item === undefined || r.item === item));

test('one statement, one table with section/item/detail', () => {
  assert.ok(rows.length > 10);
  for (const r of rows) assert.deepEqual(Object.keys(r), ['section', 'item', 'detail']);
});

test('S1 reports PUBLIC and anon grants and effective rights', () => {
  const banners = find('S1 table access', 'banners')[0].detail;
  assert.match(banners, /explicit_acl=PUBLIC:SELECT/);
  assert.match(banners, /effective anon=S/, 'PUBLIC grant gives anon SELECT');
  const quotes = find('S1 table access', 'quotes')[0].detail;
  assert.match(quotes, /anon:SELECT/);
  const ships = find('S1 table access', 'shipments')[0].detail;
  assert.match(ships, /defaults: owner only/);
});

test('S3 shows that a function with default ACL is executable by PUBLIC', () => {
  assert.match(find('S3 function', 'backend_fn()')[0].detail, /PUBLIC_execute=true; anon_execute=true/);
});

test('S9 to S12 match the backend verification rule exactly (NULLs, providers, no email)', () => {
  const expectedVerified = USERS.filter(hasVerifiedEmail).length;
  const s9 = Object.fromEntries(find('S9 accounts').map((r) => [r.item, Number(r.detail)]));
  assert.equal(s9['total'], USERS.length);
  assert.equal(s9['verified (either rule)'], expectedVerified);
  assert.equal(expectedVerified, 2);
  assert.equal(s9['verified by external provider'], 1);
  assert.equal(s9['auto-confirmed legacy (confirmed, no confirmation email, no provider)'], 2); // b and e (string "true")
  assert.equal(s9['confirmation sent, not confirmed'], 1);
  assert.equal(s9['no email on account'], 1);
  assert.equal(find('S11 unverified with linked shipments')[0].detail, '2 / 2');
  assert.equal(find('S12 unlinked shipments, unverified email match')[0].detail, '1');
  assert.equal(find('S12 unlinked shipments, verified email match')[0].detail, '2');
  assert.equal(find('S13 linked, different email')[0].detail, '1');
});

test('no customer data in the output (emails never appear)', () => {
  const all = JSON.stringify(rows);
  for (const u of USERS) if (u.email) assert.ok(!all.toLowerCase().includes(u.email.toLowerCase()), u.email);
  assert.ok(!all.includes('blog/a.png'));
  assert.match(find('S5 bucket', 'public-site')[0].detail, /files=2; top_folders=1/);
});
