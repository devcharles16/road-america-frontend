-- ===========================================================================
-- Stage B security migration (consolidated). Road America, 2026-12-16.
-- ===========================================================================
-- Run ONCE in the Supabase SQL editor (as postgres), only after approval.
-- Safe to re-run. Everything runs in one transaction: if any statement fails,
-- nothing is changed.
--
-- Principle: the browser (roles anon and authenticated) gets only what the
-- website needs; everything else goes through the backend (service_role),
-- which checks roles and ownership.
--   Browser may READ:   published blog posts; the site banner; its own profile.
--   Browser may WRITE:  its own profile (not its role).
--   Everything else:    backend only.
--
-- Parts
--   1  quotes, shipments: server-only (records the 2026-12-16 containment)
--   2  other operational tables: server-only
--   3  backend-only database functions
--   4  banners: public read only (editing through the backend, staff only)
--   5  blog_posts: RLS on; public read of PUBLISHED posts only; no browser writes
--   6  profiles: own row only; nobody can give themselves a role
--   7  all public tables: no TRUNCATE / REFERENCES / TRIGGER for browser roles
--   8  secure defaults for future tables and functions
--   9  quote_notifications table (backend duplicate-prevention ledger)
--  10  verification gate: roll back unless every check passes
--
-- Verification runs INSIDE the transaction (Part 10) before COMMIT: if any
-- required check is false or NULL, everything is rolled back automatically.
-- The same checks can be re-run later, read-only, with the query at the end.
-- Rollback instructions are at the very end.
-- ===========================================================================

begin;

-- Helper: drop every policy on a table (used where the policy set is
-- replaced by an exact, reviewed set).
create or replace function pg_temp.drop_all_policies(t text)
returns void language plpgsql as $$
declare r record;
begin
  for r in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
    execute format('drop policy if exists %I on public.%I', r.policyname, t);
  end loop;
end $$;

-- 1. quotes and shipments: server-only --------------------------------------
alter table public.quotes enable row level security;
alter table public.shipments enable row level security;
select pg_temp.drop_all_policies('quotes');
select pg_temp.drop_all_policies('shipments');
revoke all on table public.quotes, public.shipments from anon, authenticated, public;
grant select, insert, update on table public.quotes, public.shipments to service_role;
revoke delete, truncate on table public.quotes, public.shipments from service_role; -- backend never deletes these

do $$
declare r record;
begin
  for r in
    select s.relname from pg_class s
    join pg_depend d on d.objid = s.oid and d.deptype in ('a', 'i')
    join pg_class t on t.oid = d.refobjid
    join pg_namespace n on n.oid = s.relnamespace
    where s.relkind = 'S' and n.nspname = 'public' and t.relname in ('quotes', 'shipments')
  loop
    execute format('revoke all on sequence public.%I from anon, authenticated, public', r.relname);
    execute format('grant usage, select on sequence public.%I to service_role', r.relname);
  end loop;
end $$;

-- 2. Other operational tables: server-only (missing tables are skipped) ------
do $$
declare t text;
begin
  foreach t in array array[
    'payment_authorizations', 'booking_selections', 'booking_details',
    'booking_cancellations', 'booking_audit_log',
    'customer_notification_preferences', 'business_inquiries'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('revoke all on table public.%I from anon, authenticated, public', t);
      execute format('grant select, insert, update, delete on table public.%I to service_role', t);
    end if;
  end loop;
end $$;

-- 3. Backend-only database functions ----------------------------------------
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (
      'convert_quote_to_shipment', 'apply_website_tracking_status',
      'begin_capture_unless_canceled', 'confirm_booking_revision',
      'record_cancellation_request', 'resolve_material_change_review',
      'update_shipment_status', 'upsert_booking_details'
    )
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end $$;

-- 4. banners: public read only ----------------------------------------------
alter table public.banners enable row level security;
select pg_temp.drop_all_policies('banners');
create policy banners_public_read on public.banners
  for select to anon, authenticated using (true);
revoke all on table public.banners from anon, authenticated, public;
grant select on table public.banners to anon, authenticated;
grant select, insert, update on table public.banners to service_role;

-- 5. blog_posts: public read of published posts only -------------------------
alter table public.blog_posts enable row level security;
select pg_temp.drop_all_policies('blog_posts');
create policy blog_posts_public_read_published on public.blog_posts
  for select to anon, authenticated using (status = 'published');
revoke all on table public.blog_posts from anon, authenticated, public;
grant select on table public.blog_posts to anon, authenticated;
grant select, insert, update, delete on table public.blog_posts to service_role;

-- 6. profiles: own row only; roles only via staff tools ---------------------
alter table public.profiles enable row level security;
select pg_temp.drop_all_policies('profiles');
create policy profiles_select_own on public.profiles
  for select to authenticated using (id = auth.uid());
create policy profiles_insert_own on public.profiles
  for insert to authenticated with check (id = auth.uid());
create policy profiles_update_own on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
revoke all on table public.profiles from anon, authenticated, public;
grant select, insert, update on table public.profiles to authenticated;
grant select, insert, update, delete on table public.profiles to service_role;

create or replace function public.profiles_protect_role()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' and new.role is not null and lower(new.role::text) <> 'client' then
      raise exception 'A profile role can only be assigned by staff.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and new.role is distinct from old.role then
      raise exception 'A profile role can only be changed by staff.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.profiles_protect_role() from public, anon, authenticated;
drop trigger if exists profiles_protect_role on public.profiles;
create trigger profiles_protect_role
  before insert or update on public.profiles
  for each row execute function public.profiles_protect_role();

-- 7. No TRUNCATE / REFERENCES / TRIGGER for browser roles on any public table
do $$
declare r record;
begin
  for r in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
  loop
    execute format('revoke truncate, references, trigger on table public.%I from anon, authenticated, public', r.relname);
  end loop;
end $$;

-- 8. Secure defaults for future objects created by postgres -----------------
-- PUBLIC's EXECUTE on new functions comes from the GLOBAL default and cannot
-- be removed per-schema, so it is revoked globally. Supabase's grants to
-- anon/authenticated are per-schema defaults, revoked per-schema.
-- Note: functions postgres creates later in any schema (including extension
-- functions) then need an explicit GRANT EXECUTE if a browser role must call them.
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;

-- 9. Quote notification ledger (server-only) ---------------------------------
create table if not exists public.quote_notifications (
  reference_id text not null references public.quotes (reference_id) on delete cascade,
  kind text not null check (kind in ('admin', 'customer')),
  status text not null check (status in ('sending', 'sent', 'failed')),
  attempts integer not null default 1 check (attempts >= 1),
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (reference_id, kind)
);
alter table public.quote_notifications enable row level security;
revoke all on table public.quote_notifications from anon, authenticated, public;
grant select, insert, update on table public.quote_notifications to service_role;

-- 10. Verification gate (inside the transaction). If ANY required check is
--     false or NULL, the whole migration is rolled back and nothing changes.
create temp view stage_b_checks as
with checks(check_name, ok) as (values
  -- server-only tables: no browser privileges at all
  ('quotes: no anon/authenticated access',
     not has_table_privilege('anon', 'public.quotes', 'select,insert,update,delete,truncate')
     and not has_table_privilege('authenticated', 'public.quotes', 'select,insert,update,delete,truncate')),
  ('shipments: no anon/authenticated access',
     not has_table_privilege('anon', 'public.shipments', 'select,insert,update,delete,truncate')
     and not has_table_privilege('authenticated', 'public.shipments', 'select,insert,update,delete,truncate')),
  ('quotes/shipments: RLS on, no policies',
     (select bool_and(relrowsecurity) from pg_class where oid in ('public.quotes'::regclass, 'public.shipments'::regclass))
     and not exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('quotes', 'shipments'))),
  ('other operational tables: no anon/authenticated access',
     not exists (
       select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname in ('payment_authorizations', 'booking_selections', 'booking_details',
         'booking_cancellations', 'booking_audit_log', 'customer_notification_preferences', 'business_inquiries', 'quote_notifications')
         and (has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate')
              or has_table_privilege('authenticated', c.oid, 'select,insert,update,delete,truncate')))),
  ('backend functions: service role only',
     not exists (
       select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in ('convert_quote_to_shipment', 'apply_website_tracking_status',
         'begin_capture_unless_canceled', 'confirm_booking_revision', 'record_cancellation_request',
         'resolve_material_change_review', 'update_shipment_status', 'upsert_booking_details')
         and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
              or not has_function_privilege('service_role', p.oid, 'execute')))),
  ('banners: browser read only',
     has_table_privilege('anon', 'public.banners', 'select')
     and not has_table_privilege('anon', 'public.banners', 'insert,update,delete,truncate')
     and not has_table_privilege('authenticated', 'public.banners', 'insert,update,delete,truncate')),
  ('blog_posts: RLS on, browser read only, published-only policy',
     (select relrowsecurity from pg_class where oid = 'public.blog_posts'::regclass)
     and has_table_privilege('anon', 'public.blog_posts', 'select')
     and not has_table_privilege('anon', 'public.blog_posts', 'insert,update,delete,truncate')
     and not has_table_privilege('authenticated', 'public.blog_posts', 'insert,update,delete,truncate')
     and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'blog_posts'
                 and policyname = 'blog_posts_public_read_published')
     and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'blog_posts') = 1),
  ('profiles: RLS on, own-row policies only, no anon, no delete/truncate',
     (select relrowsecurity from pg_class where oid = 'public.profiles'::regclass)
     and not has_table_privilege('anon', 'public.profiles', 'select,insert,update,delete,truncate')
     and not has_table_privilege('authenticated', 'public.profiles', 'delete,truncate')
     and (select array_agg(policyname::text order by policyname) from pg_policies where schemaname = 'public' and tablename = 'profiles')
         = array['profiles_insert_own', 'profiles_select_own', 'profiles_update_own']),
  ('profiles: role-protection trigger enabled',
     exists (select 1 from pg_trigger where tgname = 'profiles_protect_role' and tgrelid = 'public.profiles'::regclass and tgenabled = 'O')),
  ('no TRUNCATE/REFERENCES/TRIGGER for browser roles on any public table',
     not exists (
       select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p')
         and (has_table_privilege('anon', c.oid, 'truncate,references,trigger')
              or has_table_privilege('authenticated', c.oid, 'truncate,references,trigger')))),
  -- Backend permissions, one privilege per check (a comma-separated list in
  -- has_table_privilege is true if ANY of the privileges is held).
  ('backend (service_role) can SELECT quotes',
     to_regclass('public.quotes') is not null and has_table_privilege('service_role', to_regclass('public.quotes'), 'select')),
  ('backend (service_role) can INSERT quotes',
     to_regclass('public.quotes') is not null and has_table_privilege('service_role', to_regclass('public.quotes'), 'insert')),
  ('backend (service_role) can UPDATE quotes',
     to_regclass('public.quotes') is not null and has_table_privilege('service_role', to_regclass('public.quotes'), 'update')),
  ('backend (service_role) can SELECT shipments',
     to_regclass('public.shipments') is not null and has_table_privilege('service_role', to_regclass('public.shipments'), 'select')),
  ('backend (service_role) can INSERT shipments',
     to_regclass('public.shipments') is not null and has_table_privilege('service_role', to_regclass('public.shipments'), 'insert')),
  ('backend (service_role) can UPDATE shipments',
     to_regclass('public.shipments') is not null and has_table_privilege('service_role', to_regclass('public.shipments'), 'update')),
  ('backend (service_role) can SELECT blog_posts',
     to_regclass('public.blog_posts') is not null and has_table_privilege('service_role', to_regclass('public.blog_posts'), 'select')),
  ('backend (service_role) can INSERT blog_posts',
     to_regclass('public.blog_posts') is not null and has_table_privilege('service_role', to_regclass('public.blog_posts'), 'insert')),
  ('backend (service_role) can UPDATE blog_posts',
     to_regclass('public.blog_posts') is not null and has_table_privilege('service_role', to_regclass('public.blog_posts'), 'update')),
  ('backend (service_role) can DELETE blog_posts',
     to_regclass('public.blog_posts') is not null and has_table_privilege('service_role', to_regclass('public.blog_posts'), 'delete')),
  ('backend (service_role) can SELECT banners',
     to_regclass('public.banners') is not null and has_table_privilege('service_role', to_regclass('public.banners'), 'select')),
  ('backend (service_role) can INSERT banners',
     to_regclass('public.banners') is not null and has_table_privilege('service_role', to_regclass('public.banners'), 'insert')),
  ('backend (service_role) can UPDATE banners',
     to_regclass('public.banners') is not null and has_table_privilege('service_role', to_regclass('public.banners'), 'update')),
  ('backend (service_role) can SELECT profiles',
     to_regclass('public.profiles') is not null and has_table_privilege('service_role', to_regclass('public.profiles'), 'select')),
  ('backend (service_role) can INSERT profiles',
     to_regclass('public.profiles') is not null and has_table_privilege('service_role', to_regclass('public.profiles'), 'insert')),
  ('backend (service_role) can UPDATE profiles',
     to_regclass('public.profiles') is not null and has_table_privilege('service_role', to_regclass('public.profiles'), 'update')),
  ('backend (service_role) can DELETE profiles',
     to_regclass('public.profiles') is not null and has_table_privilege('service_role', to_regclass('public.profiles'), 'delete')),
  ('backend (service_role) can SELECT quote_notifications',
     to_regclass('public.quote_notifications') is not null and has_table_privilege('service_role', to_regclass('public.quote_notifications'), 'select')),
  ('backend (service_role) can INSERT quote_notifications',
     to_regclass('public.quote_notifications') is not null and has_table_privilege('service_role', to_regclass('public.quote_notifications'), 'insert')),
  ('backend (service_role) can UPDATE quote_notifications',
     to_regclass('public.quote_notifications') is not null and has_table_privilege('service_role', to_regclass('public.quote_notifications'), 'update')),
  ('future functions: no global PUBLIC execute for postgres',
     exists (select 1 from pg_default_acl d where pg_get_userbyid(d.defaclrole) = 'postgres'
             and d.defaclnamespace = 0 and d.defaclobjtype = 'f'
             and not exists (select 1 from aclexplode(d.defaclacl) a where a.grantee = 0)))
)
select check_name, ok from checks;

do $$
declare
  failed text;
  total int;
begin
  select count(*), string_agg(check_name || ' = ' || coalesce(ok::text, 'NULL'), '; ' order by check_name)
         filter (where ok is not true)
    into total, failed
  from stage_b_checks;
  if total < 31 then
    raise exception 'Stage B verification incomplete (% checks). Rolled back; nothing was changed.', total;
  end if;
  if failed is not null then
    raise exception 'Stage B verification failed. Rolled back; nothing was changed. Failed checks: %', failed;
  end if;
  raise notice 'Stage B verification passed (% checks).', total;
end $$;

drop view stage_b_checks;

commit;

-- ===========================================================================
-- VERIFICATION (read-only, optional re-check later). Same checks as the
-- Part 10 gate. Expected: ok = true on every row.
-- ===========================================================================
with checks(check_name, ok) as (values
  -- server-only tables: no browser privileges at all
  ('quotes: no anon/authenticated access',
     not has_table_privilege('anon', 'public.quotes', 'select,insert,update,delete,truncate')
     and not has_table_privilege('authenticated', 'public.quotes', 'select,insert,update,delete,truncate')),
  ('shipments: no anon/authenticated access',
     not has_table_privilege('anon', 'public.shipments', 'select,insert,update,delete,truncate')
     and not has_table_privilege('authenticated', 'public.shipments', 'select,insert,update,delete,truncate')),
  ('quotes/shipments: RLS on, no policies',
     (select bool_and(relrowsecurity) from pg_class where oid in ('public.quotes'::regclass, 'public.shipments'::regclass))
     and not exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('quotes', 'shipments'))),
  ('other operational tables: no anon/authenticated access',
     not exists (
       select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname in ('payment_authorizations', 'booking_selections', 'booking_details',
         'booking_cancellations', 'booking_audit_log', 'customer_notification_preferences', 'business_inquiries', 'quote_notifications')
         and (has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate')
              or has_table_privilege('authenticated', c.oid, 'select,insert,update,delete,truncate')))),
  ('backend functions: service role only',
     not exists (
       select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in ('convert_quote_to_shipment', 'apply_website_tracking_status',
         'begin_capture_unless_canceled', 'confirm_booking_revision', 'record_cancellation_request',
         'resolve_material_change_review', 'update_shipment_status', 'upsert_booking_details')
         and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
              or not has_function_privilege('service_role', p.oid, 'execute')))),
  ('banners: browser read only',
     has_table_privilege('anon', 'public.banners', 'select')
     and not has_table_privilege('anon', 'public.banners', 'insert,update,delete,truncate')
     and not has_table_privilege('authenticated', 'public.banners', 'insert,update,delete,truncate')),
  ('blog_posts: RLS on, browser read only, published-only policy',
     (select relrowsecurity from pg_class where oid = 'public.blog_posts'::regclass)
     and has_table_privilege('anon', 'public.blog_posts', 'select')
     and not has_table_privilege('anon', 'public.blog_posts', 'insert,update,delete,truncate')
     and not has_table_privilege('authenticated', 'public.blog_posts', 'insert,update,delete,truncate')
     and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'blog_posts'
                 and policyname = 'blog_posts_public_read_published')
     and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'blog_posts') = 1),
  ('profiles: RLS on, own-row policies only, no anon, no delete/truncate',
     (select relrowsecurity from pg_class where oid = 'public.profiles'::regclass)
     and not has_table_privilege('anon', 'public.profiles', 'select,insert,update,delete,truncate')
     and not has_table_privilege('authenticated', 'public.profiles', 'delete,truncate')
     and (select array_agg(policyname::text order by policyname) from pg_policies where schemaname = 'public' and tablename = 'profiles')
         = array['profiles_insert_own', 'profiles_select_own', 'profiles_update_own']),
  ('profiles: role-protection trigger enabled',
     exists (select 1 from pg_trigger where tgname = 'profiles_protect_role' and tgrelid = 'public.profiles'::regclass and tgenabled = 'O')),
  ('no TRUNCATE/REFERENCES/TRIGGER for browser roles on any public table',
     not exists (
       select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p')
         and (has_table_privilege('anon', c.oid, 'truncate,references,trigger')
              or has_table_privilege('authenticated', c.oid, 'truncate,references,trigger')))),
  -- Backend permissions, one privilege per check (a comma-separated list in
  -- has_table_privilege is true if ANY of the privileges is held).
  ('backend (service_role) can SELECT quotes',
     to_regclass('public.quotes') is not null and has_table_privilege('service_role', to_regclass('public.quotes'), 'select')),
  ('backend (service_role) can INSERT quotes',
     to_regclass('public.quotes') is not null and has_table_privilege('service_role', to_regclass('public.quotes'), 'insert')),
  ('backend (service_role) can UPDATE quotes',
     to_regclass('public.quotes') is not null and has_table_privilege('service_role', to_regclass('public.quotes'), 'update')),
  ('backend (service_role) can SELECT shipments',
     to_regclass('public.shipments') is not null and has_table_privilege('service_role', to_regclass('public.shipments'), 'select')),
  ('backend (service_role) can INSERT shipments',
     to_regclass('public.shipments') is not null and has_table_privilege('service_role', to_regclass('public.shipments'), 'insert')),
  ('backend (service_role) can UPDATE shipments',
     to_regclass('public.shipments') is not null and has_table_privilege('service_role', to_regclass('public.shipments'), 'update')),
  ('backend (service_role) can SELECT blog_posts',
     to_regclass('public.blog_posts') is not null and has_table_privilege('service_role', to_regclass('public.blog_posts'), 'select')),
  ('backend (service_role) can INSERT blog_posts',
     to_regclass('public.blog_posts') is not null and has_table_privilege('service_role', to_regclass('public.blog_posts'), 'insert')),
  ('backend (service_role) can UPDATE blog_posts',
     to_regclass('public.blog_posts') is not null and has_table_privilege('service_role', to_regclass('public.blog_posts'), 'update')),
  ('backend (service_role) can DELETE blog_posts',
     to_regclass('public.blog_posts') is not null and has_table_privilege('service_role', to_regclass('public.blog_posts'), 'delete')),
  ('backend (service_role) can SELECT banners',
     to_regclass('public.banners') is not null and has_table_privilege('service_role', to_regclass('public.banners'), 'select')),
  ('backend (service_role) can INSERT banners',
     to_regclass('public.banners') is not null and has_table_privilege('service_role', to_regclass('public.banners'), 'insert')),
  ('backend (service_role) can UPDATE banners',
     to_regclass('public.banners') is not null and has_table_privilege('service_role', to_regclass('public.banners'), 'update')),
  ('backend (service_role) can SELECT profiles',
     to_regclass('public.profiles') is not null and has_table_privilege('service_role', to_regclass('public.profiles'), 'select')),
  ('backend (service_role) can INSERT profiles',
     to_regclass('public.profiles') is not null and has_table_privilege('service_role', to_regclass('public.profiles'), 'insert')),
  ('backend (service_role) can UPDATE profiles',
     to_regclass('public.profiles') is not null and has_table_privilege('service_role', to_regclass('public.profiles'), 'update')),
  ('backend (service_role) can DELETE profiles',
     to_regclass('public.profiles') is not null and has_table_privilege('service_role', to_regclass('public.profiles'), 'delete')),
  ('backend (service_role) can SELECT quote_notifications',
     to_regclass('public.quote_notifications') is not null and has_table_privilege('service_role', to_regclass('public.quote_notifications'), 'select')),
  ('backend (service_role) can INSERT quote_notifications',
     to_regclass('public.quote_notifications') is not null and has_table_privilege('service_role', to_regclass('public.quote_notifications'), 'insert')),
  ('backend (service_role) can UPDATE quote_notifications',
     to_regclass('public.quote_notifications') is not null and has_table_privilege('service_role', to_regclass('public.quote_notifications'), 'update')),
  ('future functions: no global PUBLIC execute for postgres',
     exists (select 1 from pg_default_acl d where pg_get_userbyid(d.defaclrole) = 'postgres'
             and d.defaclnamespace = 0 and d.defaclobjtype = 'f'
             and not exists (select 1 from aclexplode(d.defaclacl) a where a.grantee = 0)))
)
select check_name, ok from checks order by ok, check_name;

-- ===========================================================================
-- ROLLBACK (only if a specific part causes a problem; run the line(s) for
-- that part). Parts 1, 2 and 7 are intentionally not reversible here, since
-- restoring those privileges would re-create the exposures.
-- ===========================================================================
-- Part 3, one function (example):
--   grant execute on function public.<function_name>(<args>) to authenticated;
-- Part 4, banners (old behaviour let ANY signed-in user edit; not recommended):
--   create policy "Authenticated can update banners" on public.banners for update to authenticated using (true) with check (true);
--   grant update on table public.banners to authenticated;
-- Part 5, blog_posts: keep RLS; if published posts stop showing, check the policy:
--   select * from pg_policies where tablename = 'blog_posts';
-- Part 6, profiles role guard:
--   drop trigger if exists profiles_protect_role on public.profiles;
-- Part 6, profiles policies: restore the previous policies from the Stage B
--   review results (S2 rows for profiles) if a sign-in or registration
--   problem appears.
-- Part 8, built-in function default (weakens the secure default):
--   alter default privileges for role postgres grant execute on functions to public;
-- Part 9 (loses the send history; the backend falls back to memory):
--   drop table if exists public.quote_notifications;
