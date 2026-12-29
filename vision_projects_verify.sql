-- Read-only verification for vision_projects_setup.sql. Run in the Supabase
-- SQL editor right AFTER the migration (and again after any rollback of
-- application code). It changes nothing: SELECT statements only.
-- Every row must show ok = true.

with checks(check_name, ok) as (
  -- Tables exist with RLS on
  select 'table exists with RLS: ' || t, coalesce((
    select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = t and c.relkind = 'r'), false)
  from unnest(array['ra_projects', 'ra_project_history', 'ra_vision', 'ra_vision_history']) t

  -- No policies (browser roles get nothing even if a grant appeared)
  union all
  select 'no RLS policies on ' || t, not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = t)
  from unnest(array['ra_projects', 'ra_project_history', 'ra_vision', 'ra_vision_history']) t

  -- anon / authenticated have no table privileges
  union all
  select 'no ' || r || ' privileges on ' || t, not exists (
    select 1 from information_schema.role_table_grants
    where table_schema = 'public' and table_name = t and grantee = r)
  from unnest(array['ra_projects', 'ra_project_history', 'ra_vision', 'ra_vision_history']) t,
       unnest(array['anon', 'authenticated', 'PUBLIC']) r

  -- service_role can read; history is insert-only for it
  union all
  select 'service_role can select ' || t, has_table_privilege('service_role', 'public.' || t, 'select')
  from unnest(array['ra_projects', 'ra_project_history', 'ra_vision', 'ra_vision_history']) t
  union all
  select 'service_role cannot delete/truncate ' || t,
    not has_table_privilege('service_role', 'public.' || t, 'delete')
    and not has_table_privilege('service_role', 'public.' || t, 'truncate')
  from unnest(array['ra_projects', 'ra_project_history', 'ra_vision', 'ra_vision_history']) t
  union all
  select 'service_role cannot update history ' || t, not has_table_privilege('service_role', 'public.' || t, 'update')
  from unnest(array['ra_project_history', 'ra_vision_history']) t

  -- Save functions: callable by service_role only
  union all
  select 'execute ' || f || ' only by service_role',
    has_function_privilege('service_role', f, 'execute')
    and not has_function_privilege('anon', f, 'execute')
    and not has_function_privilege('authenticated', f, 'execute')
  from unnest(array[
    'public.ra_project_save(uuid, integer, jsonb, uuid, text, text)',
    'public.ra_vision_save(jsonb, uuid, text, text)']) f

  -- Guard triggers present
  union all
  select 'trigger ' || tg, exists (select 1 from pg_trigger where tgname = tg and not tgisinternal)
  from unnest(array['ra_projects_via_save', 'ra_vision_via_save',
                    'ra_project_history_append_only', 'ra_project_history_no_truncate',
                    'ra_vision_history_append_only', 'ra_vision_history_no_truncate']) tg

  -- Relationship used by the history view's ra_projects(title) embed
  union all
  select 'history -> projects foreign key', exists (
    select 1 from pg_constraint
    where conrelid = 'public.ra_project_history'::regclass and contype = 'f'
      and confrelid = 'public.ra_projects'::regclass)
)
select check_name, ok from checks order by ok, check_name;
