-- Stage B pre-migration review: ONE read-only query, ONE results table.
-- Columns: section | item | detail. Counts, names and settings only; no
-- customer names, emails, phone numbers or record contents are returned.
-- Run in the Supabase SQL editor (as postgres) and export the result.
--
-- Notes
-- - Privileges: explicit ACL entries are read from the catalog with
--   aclexplode(), where grantee 0 means PUBLIC (information_schema can omit
--   PUBLIC grants). A NULL ACL means "built-in defaults": for tables that is
--   owner-only; for functions it INCLUDES EXECUTE for PUBLIC. "Effective"
--   columns use has_*_privilege, which also counts role membership and PUBLIC.
-- - Email verification uses exactly the backend rule (hasVerifiedEmail):
--   verified = (confirmation email sent AND confirmed at or after it)
--              OR an external identity (provider <> 'email') whose
--              identity_data.email_verified is boolean true and whose email
--              equals the account email (case-insensitive).
--   Accounts without an email are never verified. NULL timestamps never count.

with
tbl as (
  select c.oid, c.relname, c.relkind, c.relrowsecurity, c.relacl
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
),
tbl_acl as (
  select t.oid, string_agg(
           case a.grantee when 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end || ':' || a.privilege_type,
           ', ' order by 1) as acl
  from tbl t, aclexplode(t.relacl) a
  where a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated')
  group by t.oid
),
col_acl as (
  select t.oid, count(*) as n
  from tbl t join pg_attribute att on att.attrelid = t.oid and att.attnum > 0 and not att.attisdropped
  cross join lateral aclexplode(att.attacl) a
  where a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated')
  group by t.oid
),
eff as (
  select t.oid,
    concat_ws('',
      case when has_table_privilege('anon', t.oid, 'select') then 'S' end,
      case when has_table_privilege('anon', t.oid, 'insert') then 'I' end,
      case when has_table_privilege('anon', t.oid, 'update') then 'U' end,
      case when has_table_privilege('anon', t.oid, 'delete') then 'D' end) as anon,
    concat_ws('',
      case when has_table_privilege('authenticated', t.oid, 'select') then 'S' end,
      case when has_table_privilege('authenticated', t.oid, 'insert') then 'I' end,
      case when has_table_privilege('authenticated', t.oid, 'update') then 'U' end,
      case when has_table_privilege('authenticated', t.oid, 'delete') then 'D' end) as auth
  from tbl t
),
fn as (
  select p.oid, p.oid::regprocedure::text as sig, p.prosecdef, pg_get_userbyid(p.proowner) as owner,
    p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
),
u as (
  select uu.id,
    nullif(btrim(lower(uu.email)), '') as email,
    uu.email_confirmed_at, uu.confirmation_sent_at
  from auth.users uu
),
uv as (
  select u.*,
    (u.email is not null and u.confirmation_sent_at is not null and u.email_confirmed_at is not null
       and u.email_confirmed_at >= u.confirmation_sent_at) as by_confirmation,
    (u.email is not null and exists (
       select 1 from auth.identities i
       where i.user_id = u.id and i.provider <> 'email'
         and jsonb_typeof(i.identity_data -> 'email_verified') = 'boolean'
         and (i.identity_data ->> 'email_verified')::boolean
         and btrim(lower(i.identity_data ->> 'email')) = u.email)) as by_provider
  from u
),
uvv as (select uv.*, (by_confirmation or by_provider) as verified from uv),
rows as (
  -- S1 tables and views: RLS, explicit ACL (incl. PUBLIC), column grants, effective rights
  select 1 as ord, 'S1 table access' as section, t.relname::text as item,
    concat('kind=', t.relkind, '; rls=', case when t.relkind in ('r', 'p') then t.relrowsecurity::text else 'n/a' end,
           '; explicit_acl=', coalesce(ta.acl, case when t.relacl is null then '(defaults: owner only)' else '(none for anon/authenticated/PUBLIC)' end),
           '; column_grants=', coalesce(ca.n, 0),
           '; effective anon=', nullif(e.anon, ''), ' authenticated=', nullif(e.auth, '')) as detail
  from tbl t left join tbl_acl ta on ta.oid = t.oid left join col_acl ca on ca.oid = t.oid join eff e on e.oid = t.oid

  union all -- S2 policies (public schema)
  select 2, 'S2 policy', tablename || '.' || policyname,
    concat('cmd=', cmd, '; roles=', array_to_string(roles, ','), '; using=', left(coalesce(qual, '-'), 300), '; check=', left(coalesce(with_check, '-'), 300))
  from pg_policies where schemaname = 'public'

  union all -- S3 functions in public
  select 3, 'S3 function', f.sig,
    concat('security_definer=', f.prosecdef::text, '; owner=', f.owner, '; PUBLIC_execute=', f.public_exec::text,
           '; anon_execute=', has_function_privilege('anon', f.oid, 'execute')::text,
           '; authenticated_execute=', has_function_privilege('authenticated', f.oid, 'execute')::text,
           '; service_role_execute=', has_function_privilege('service_role', f.oid, 'execute')::text)
  from fn f

  union all -- S4 views
  select 4, 'S4 view', t.relname::text,
    concat('options=', coalesce(array_to_string(c.reloptions, ','), '-'),
           '; reads_quotes_or_shipments=', (pg_get_viewdef(t.oid) ilike '%quotes%' or pg_get_viewdef(t.oid) ilike '%shipments%')::text)
  from tbl t join pg_class c on c.oid = t.oid where t.relkind in ('v', 'm')

  union all -- S5 storage buckets (counts only; no file or folder names)
  select 5, 'S5 bucket', b.id,
    concat('public=', b.public::text, '; size_limit=', coalesce(b.file_size_limit::text, '-'),
           '; mime=', coalesce(array_to_string(b.allowed_mime_types, ','), '-'),
           '; files=', (select count(*) from storage.objects o where o.bucket_id = b.id),
           '; top_folders=', (select count(distinct split_part(o.name, '/', 1)) from storage.objects o where o.bucket_id = b.id))
  from storage.buckets b
  union all -- S5 storage policies
  select 5, 'S5 storage policy', tablename || '.' || policyname,
    concat('cmd=', cmd, '; roles=', array_to_string(roles, ','), '; using=', left(coalesce(qual, '-'), 300), '; check=', left(coalesce(with_check, '-'), 300))
  from pg_policies where schemaname = 'storage'

  union all -- S6 default privileges
  select 6, 'S6 default privileges', concat(pg_get_userbyid(d.defaclrole), ' / ', coalesce(d.defaclnamespace::regnamespace::text, '(global)'), ' / ', d.defaclobjtype),
    d.defaclacl::text
  from pg_default_acl d

  union all -- S7 migration preconditions (all should be true)
  select 7, 'S7 precondition', x.k, x.v::text from (values
    ('quotes exists', to_regclass('public.quotes') is not null),
    ('shipments exists', to_regclass('public.shipments') is not null),
    ('banners exists', to_regclass('public.banners') is not null),
    ('profiles exists', to_regclass('public.profiles') is not null),
    ('profiles.role exists', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'role')),
    ('quotes.reference_id is unique', exists (
       select 1 from pg_constraint con join pg_class t on t.oid = con.conrelid join pg_namespace n on n.oid = t.relnamespace
       where n.nspname = 'public' and t.relname = 'quotes' and con.contype in ('u', 'p')
         and con.conkey = array[(select attnum from pg_attribute where attrelid = t.oid and attname = 'reference_id')]::smallint[])),
    ('quote_notifications not yet created', to_regclass('public.quote_notifications') is null)
  ) as x(k, v)

  union all -- S8 triggers on profiles
  select 8, 'S8 profiles trigger', t.tgname::text, pg_get_triggerdef(t.oid)
  from pg_trigger t where t.tgrelid = to_regclass('public.profiles') and not t.tgisinternal

  union all -- S9 accounts by verification evidence (counts)
  select 9, 'S9 accounts', x.k, x.v::text from (
    select 'total' as k, count(*) as v from uvv
    union all select 'verified (either rule)', count(*) filter (where verified) from uvv
    union all select 'verified by confirmation email', count(*) filter (where by_confirmation) from uvv
    union all select 'verified by external provider', count(*) filter (where by_provider) from uvv
    union all select 'auto-confirmed legacy (confirmed, no confirmation email, no provider)', count(*) filter (where not verified and email_confirmed_at is not null and confirmation_sent_at is null) from uvv
    union all select 'confirmation sent, not confirmed', count(*) filter (where not verified and confirmation_sent_at is not null and email_confirmed_at is null) from uvv
    union all select 'other unverified', count(*) filter (where not verified and not (email_confirmed_at is not null and confirmation_sent_at is null) and not (confirmation_sent_at is not null and email_confirmed_at is null)) from uvv
    union all select 'no email on account', count(*) filter (where email is null) from uvv
  ) x

  union all -- S10 external identities by provider (counts)
  select 10, 'S10 external identities', i.provider,
    concat('identities=', count(*), '; with boolean email_verified=true=', count(*) filter (where jsonb_typeof(i.identity_data -> 'email_verified') = 'boolean' and (i.identity_data ->> 'email_verified')::boolean))
  from auth.identities i where i.provider <> 'email' group by i.provider

  union all -- S11 unverified accounts with linked shipments (still shown to them)
  select 11, 'S11 unverified with linked shipments', 'accounts / shipments',
    concat(count(distinct s.user_id), ' / ', count(*))
  from public.shipments s join uvv on uvv.id = s.user_id where not uvv.verified

  union all -- S12 unlinked shipments whose email matches an unverified account (need staff linking)
  select 12, 'S12 unlinked shipments, unverified email match', 'shipments',
    count(*)::text
  from public.shipments s join uvv on uvv.email = btrim(lower(s.customer_email))
  where s.user_id is null and s.customer_email is not null and not uvv.verified

  union all -- S12b same, verified accounts (these WILL see them in My Shipments)
  select 12, 'S12 unlinked shipments, verified email match', 'shipments',
    count(*)::text
  from public.shipments s join uvv on uvv.email = btrim(lower(s.customer_email))
  where s.user_id is null and s.customer_email is not null and uvv.verified

  union all -- S13 linked shipments whose email differs from the account email
  select 13, 'S13 linked, different email', 'shipments',
    count(*)::text
  from public.shipments s join uvv on uvv.id = s.user_id
  where s.customer_email is not null and uvv.email is distinct from btrim(lower(s.customer_email))

  union all -- S14 staff roles
  select 14, 'S14 staff roles', coalesce(role::text, '(null)'), count(*)::text
  from public.profiles where role in ('admin', 'employee') group by role
)
select section, item, detail from rows order by ord, section, item;
