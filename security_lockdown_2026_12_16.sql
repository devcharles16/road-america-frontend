-- Security lockdown, 2026-12-16 (version-controlled record + hardening).
--
-- Part 1 records the emergency containment already applied in production on
-- 2026-12-16 (quotes and shipments: RLS on, no access for anon,
-- authenticated or PUBLIC; the backend's service role keeps
-- SELECT/INSERT/UPDATE). Re-running it is safe and changes nothing further.
-- Parts 2 to 7 are NEW and need approval before being run in production.
-- This migration is independent of application deployments: the backend
-- works before and after it (the quote-notification ledger falls back to an
-- in-memory record until Part 7 creates its table).
--
-- Principle: customer and operational tables are server-only. The browser
-- reaches them only through backend endpoints that check the user's role and
-- ownership. Deliberately public: published blog posts and the site banner
-- (read only), and each signed-in user's own profile.
--
-- Safe to re-run. Run in the Supabase SQL editor (as postgres), then run the
-- verification queries at the end.

begin;

-- 1. quotes and shipments: server-only (records the emergency containment)
alter table public.quotes enable row level security;
alter table public.shipments enable row level security;
revoke all on table public.quotes, public.shipments from anon, authenticated, public;
grant select, insert, update on table public.quotes, public.shipments to service_role;
-- NEW (least privilege): the backend never deletes quotes or shipments.
revoke delete, truncate on table public.quotes, public.shipments from service_role;

-- Remove every policy on these two tables. With no policies and no grants,
-- non-service roles are denied; the service role bypasses RLS.
do $$
declare r record;
begin
  for r in
    select tablename, policyname from pg_policies
    where schemaname = 'public' and tablename in ('quotes', 'shipments')
  loop
    execute format('drop policy if exists %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- Sequences owned by these tables (if any).
do $$
declare r record;
begin
  for r in
    select s.relname
    from pg_class s
    join pg_depend d on d.objid = s.oid and d.deptype in ('a', 'i')
    join pg_class t on t.oid = d.refobjid
    join pg_namespace n on n.oid = s.relnamespace
    where s.relkind = 'S' and n.nspname = 'public' and t.relname in ('quotes', 'shipments')
  loop
    execute format('revoke all on sequence public.%I from anon, authenticated, public', r.relname);
    execute format('grant usage, select on sequence public.%I to service_role', r.relname);
  end loop;
end $$;

-- 2. Other server-only tables: no direct browser access (RLS already denies
--    the public key; this removes the underlying grants as well). Tables that
--    don't exist are skipped.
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

-- 3. Backend-only database functions: callable by the service role only.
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

-- 4. Site banner: anyone may read it; only staff, through the backend, may
--    change it. Previously any signed-in account could update it.
alter table public.banners enable row level security;
drop policy if exists "Authenticated can update banners" on public.banners;
drop policy if exists "Authenticated can insert banners" on public.banners;
revoke insert, update, delete, truncate on table public.banners from anon, authenticated, public;
grant select, insert, update on table public.banners to service_role;

-- 5. Profiles: a signed-in user may still create and edit their own profile
--    (email, phone, name), but can never give themselves a role. Roles are
--    set only by staff tools (backend service role) or database admins.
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

-- 6. Secure defaults for FUTURE objects created by postgres: no automatic
--    access for the public or signed-in roles. Any new table or function the
--    browser should reach needs an explicit, reviewed GRANT (plus RLS policies
--    for tables). Existing objects are not affected by this part.
--
--    How PostgreSQL default privileges work (why there are two kinds below):
--    - Global defaults (no IN SCHEMA) include the built-in rule "EXECUTE on
--      every new function is granted to PUBLIC". A per-schema
--      ALTER DEFAULT PRIVILEGES ... IN SCHEMA ... REVOKE cannot remove a
--      global grant; per-schema rules only add to or remove their own
--      per-schema grants. So PUBLIC's EXECUTE must be revoked globally.
--    - Supabase's own grants to anon/authenticated are per-schema defaults
--      ("for role postgres in schema public"), so those are revoked per-schema.
--    Note: the global function rule applies to functions postgres creates in
--    ANY schema (including any extension it installs later); such functions
--    need an explicit GRANT EXECUTE if an API role must call them.
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;

-- 7. Quote notification ledger (used by the backend to send each quote's
--    staff alert and customer confirmation at most once, and to retry only
--    failed ones). Server-only.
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

commit;

-- ---------------------------------------------------------------------------
-- Verification (read-only). Expected results are in the comments.
-- ---------------------------------------------------------------------------

-- V1. No public/signed-in privileges on server-only tables. Expected: no rows.
select table_name, grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public'
  and grantee in ('anon', 'authenticated', 'PUBLIC')
  and table_name in ('quotes', 'shipments', 'payment_authorizations', 'booking_selections',
    'booking_details', 'booking_cancellations', 'booking_audit_log',
    'customer_notification_preferences', 'business_inquiries');

-- V2. RLS on and no policies left on quotes/shipments. Expected: rls true, policies 0.
select c.relname, c.relrowsecurity,
  (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('quotes', 'shipments');

-- V3. Backend-only functions. Expected: anon and authenticated false, service_role true.
select p.proname,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('service_role', p.oid, 'execute') as service_role
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('convert_quote_to_shipment', 'apply_website_tracking_status',
  'begin_capture_unless_canceled', 'confirm_booking_revision', 'record_cancellation_request',
  'resolve_material_change_review', 'update_shipment_status', 'upsert_booking_details');

-- V4. Banner: readable by anyone, not writable by anon/authenticated.
--     Expected: select true/true, update false/false.
select has_table_privilege('anon', 'public.banners', 'select') as anon_select,
       has_table_privilege('authenticated', 'public.banners', 'select') as auth_select,
       has_table_privilege('anon', 'public.banners', 'update') as anon_update,
       has_table_privilege('authenticated', 'public.banners', 'update') as auth_update;

-- V5. Profile role guard installed. Expected: one row, enabled 'O'.
select tgname, tgenabled from pg_trigger
where tgname = 'profiles_protect_role' and tgrelid = 'public.profiles'::regclass;

-- V6. Default privileges for future objects. Expected: a row for postgres
--     with objtype 'f' (functions) and NO schema, whose ACL does not include
--     "=X" (PUBLIC execute); per-schema rows for public that do not mention
--     anon= or authenticated=.
select pg_get_userbyid(d.defaclrole) as owner, d.defaclnamespace::regnamespace as schema,
       d.defaclobjtype as objtype, d.defaclacl
from pg_default_acl d
where pg_get_userbyid(d.defaclrole) = 'postgres'
order by 2 nulls first, 3;

-- V7. Notification ledger is server-only. Expected: rls true; anon/authenticated false; service_role true.
select c.relrowsecurity as rls,
  has_table_privilege('anon', 'public.quote_notifications', 'select') as anon,
  has_table_privilege('authenticated', 'public.quote_notifications', 'select') as authenticated,
  has_table_privilege('service_role', 'public.quote_notifications', 'insert') as service_role
from pg_class c where c.oid = 'public.quote_notifications'::regclass;

-- Rollback notes: Parts 1 and 2 are intentionally NOT reversible here
-- (restoring public access would recreate the exposure). If a later part
-- causes a problem: drop trigger profiles_protect_role on public.profiles
-- (Part 5); restore the two banner policies from fix_banner_rls.sql (Part 4,
-- only together with reverting the backend banner change); re-grant EXECUTE
-- on a specific function to a specific role (Part 3); restore the built-in
-- function default with "alter default privileges for role postgres grant
-- execute on functions to public" (Part 6, weakens the secure default);
-- Part 7's table can stay (the backend ignores it if unused) or be dropped
-- with "drop table public.quote_notifications" (loses the send history).
