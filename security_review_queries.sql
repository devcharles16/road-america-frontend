-- READ-ONLY review queries for Stage B (run BEFORE the migration).
-- Counts, names and settings only; no customer details are returned.
-- Run each block in the Supabase SQL editor and keep the results.

-- S1. RLS status and anon/authenticated/PUBLIC grants for every public table and view.
select c.relname as object, c.relkind, c.relrowsecurity as rls_enabled,
  (select string_agg(g.grantee || ':' || g.privilege_type, ', ' order by g.grantee, g.privilege_type)
     from information_schema.role_table_grants g
    where g.table_schema = 'public' and g.table_name = c.relname
      and g.grantee in ('anon', 'authenticated', 'PUBLIC')) as public_grants
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p')
order by 1;

-- S2. Every policy in public (the migration drops all policies on quotes and shipments).
select tablename, policyname, cmd, roles, qual, with_check
from pg_policies where schemaname = 'public' order by tablename, policyname;

-- S3. Functions in public: who can execute them, and whether they run with elevated rights.
select p.oid::regprocedure as function, p.prosecdef as security_definer,
  pg_get_userbyid(p.proowner) as owner,
  has_function_privilege('anon', p.oid, 'execute') as anon_exec,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated_exec,
  has_function_privilege('service_role', p.oid, 'execute') as service_role_exec
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' order by 1;

-- S4. Views (a view runs as its owner unless security_invoker is set, which can bypass RLS).
select c.relname as view, c.reloptions,
  pg_get_viewdef(c.oid) ilike '%quotes%' or pg_get_viewdef(c.oid) ilike '%shipments%' as reads_quotes_or_shipments
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('v', 'm');

-- S5. Storage: buckets, file counts by top-level folder, and storage policies.
select b.id, b.public, b.file_size_limit, b.allowed_mime_types,
  split_part(o.name, '/', 1) as top_folder, count(o.id) as files
from storage.buckets b left join storage.objects o on o.bucket_id = b.id
group by 1, 2, 3, 4, 5 order by 1, 5;
select policyname, cmd, roles, qual, with_check
from pg_policies where schemaname = 'storage' order by tablename, policyname;

-- S6. Current default privileges (Part 6 changes these for role postgres).
select pg_get_userbyid(d.defaclrole) as owner, d.defaclnamespace::regnamespace as schema,
       d.defaclobjtype as objtype, d.defaclacl
from pg_default_acl d order by 1, 2 nulls first, 3;

-- S7. Objects the migration expects. Expected: every row true (missing tables
--     in Part 2's list are skipped automatically; the rest are required).
select
  to_regclass('public.quotes') is not null as quotes,
  to_regclass('public.shipments') is not null as shipments,
  to_regclass('public.banners') is not null as banners,
  to_regclass('public.profiles') is not null as profiles,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'role') as profiles_has_role,
  exists (
    select 1 from pg_constraint con join pg_class t on t.oid = con.conrelid
    where t.relname = 'quotes' and con.contype in ('u', 'p')
      and con.conkey = array[(select attnum from pg_attribute where attrelid = t.oid and attname = 'reference_id')]::smallint[]
  ) as quotes_reference_id_unique,
  to_regclass('public.quote_notifications') is null as ledger_not_yet_created;

-- S8. Existing triggers on profiles (the migration adds profiles_protect_role).
select tgname, pg_get_triggerdef(t.oid) from pg_trigger t
where tgrelid = 'public.profiles'::regclass and not tgisinternal;

-- S9. Accounts by email-verification evidence (the same rule the backend uses):
--     verified = a confirmation email was sent AND confirmed afterwards.
--     Auto-confirmed legacy accounts have no confirmation_sent_at.
select
  count(*) as total_accounts,
  count(*) filter (where confirmation_sent_at is not null and email_confirmed_at >= confirmation_sent_at) as verified_by_confirmation_email,
  count(*) filter (where email_confirmed_at is not null and confirmation_sent_at is null) as auto_confirmed_legacy,
  count(*) filter (where email_confirmed_at is null) as unconfirmed
from auth.users;

-- S10. External sign-in identities (providers other than email), by provider.
select provider, count(*) from auth.identities where provider <> 'email' group by provider;

-- S11. Legacy/unverified accounts with shipments LINKED to them (still shown to them).
select count(distinct s.user_id) as unverified_accounts_with_linked_shipments, count(*) as linked_shipments
from public.shipments s join auth.users u on u.id = s.user_id
where not (u.confirmation_sent_at is not null and u.email_confirmed_at >= u.confirmation_sent_at);

-- S12. Unlinked shipments whose email matches an unverified account (these
--      customers need staff to link the shipment after confirming identity).
select count(*) as unlinked_shipments_matching_unverified_accounts
from public.shipments s join auth.users u on lower(u.email) = lower(s.customer_email)
where s.user_id is null
  and not (u.confirmation_sent_at is not null and u.email_confirmed_at >= u.confirmation_sent_at);

-- S13. Shipments linked to an account whose email differs from the shipment's
--      customer email (possible incorrect links; review case by case).
select count(*) as linked_with_different_email
from public.shipments s join auth.users u on u.id = s.user_id
where s.customer_email is not null and lower(u.email) <> lower(s.customer_email);

-- S14. Staff roles (confirm each is expected).
select role, count(*) from public.profiles where role in ('admin', 'employee') group by role;
