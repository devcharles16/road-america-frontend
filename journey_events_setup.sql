-- Customer journey analytics: one append-only table of journey events.
--
-- Prepared for review. NOT applied by Claude. Run manually in the Supabase
-- SQL editor once approved, BEFORE deploying the backend that writes it
-- (the hourly security monitor checks this table and reports a missing one).
-- Rollback: journey_events_rollback.sql. Verify: the query at the end.
--
-- What is stored (privacy):
--   * journey_id: a pseudonymous id, HMAC-SHA256 of the quote reference with a
--     server-only key (derived from BOOKING_LINK_SECRET). It cannot be turned
--     back into a reference without that key. No reference, name, email,
--     phone, address, IP address or user-agent string is stored.
--   * event, time, source (server/browser), channel (web/email/unknown),
--     package (silver/gold), device class (mobile/tablet/desktop/unknown),
--     and a small JSON "detail" of allow-listed values (for example UTM
--     campaign, landing path, waiting-time interval, amount in cents).
--   * dedupe_key: makes every write idempotent, so retries and duplicate
--     webhooks never create a second row.
--
-- Access model (same as the other private tables):
--   * RLS is enabled with NO policies, and every privilege is revoked from
--     anon/authenticated/public: the browser can never read or write it.
--   * service_role (the Express server) may only SELECT and INSERT. Rows are
--     never updated. DELETE is granted only for the retention clean-up below.
--
-- Safe to run more than once. Touches no existing table.

begin;

create table if not exists public.journey_events (
  id bigint generated always as identity primary key,
  journey_id text not null check (journey_id ~ '^[0-9a-f]{32}$'),
  event text not null check (event ~ '^[a-z][a-z_]{2,39}$'),
  occurred_at timestamptz not null default now(),
  source text not null check (source in ('server', 'browser')),
  channel text check (channel in ('web', 'email', 'unknown')),
  package text check (package in ('silver', 'gold')),
  device text check (device in ('mobile', 'tablet', 'desktop', 'unknown')),
  detail jsonb not null default '{}'::jsonb
    check (jsonb_typeof(detail) = 'object' and pg_column_size(detail) <= 2048),
  dedupe_key text not null check (length(dedupe_key) between 8 and 200),
  created_at timestamptz not null default now(),
  constraint journey_events_dedupe_key_key unique (dedupe_key)
);

create index if not exists journey_events_event_time_idx on public.journey_events (event, occurred_at);
create index if not exists journey_events_journey_time_idx on public.journey_events (journey_id, occurred_at);

alter table public.journey_events enable row level security;
revoke all on table public.journey_events from anon, authenticated, public;
revoke all on table public.journey_events from service_role;
grant select, insert, delete on table public.journey_events to service_role;

do $$
declare r record;
begin
  -- No policies: nothing but service_role (which bypasses RLS) can see a row.
  for r in select policyname from pg_policies where schemaname = 'public' and tablename = 'journey_events' loop
    execute format('drop policy if exists %I on public.journey_events', r.policyname);
  end loop;
  -- The identity sequence is never needed by the API roles.
  for r in
    select s.relname from pg_class s
    join pg_depend d on d.objid = s.oid and d.deptype in ('a', 'i')
    join pg_class t on t.oid = d.refobjid
    join pg_namespace n on n.oid = t.relnamespace
    where s.relkind = 'S' and n.nspname = 'public' and t.relname = 'journey_events'
  loop
    execute format('revoke all on sequence public.%I from anon, authenticated, public', r.relname);
  end loop;
end $$;

comment on table public.journey_events is
  'Customer journey analytics (pseudonymous; no personal data). Server-only. See journey_events_setup.sql.';

commit;

-- Retention (run manually or from a scheduled job once approved; 13 months):
--   delete from public.journey_events where occurred_at < now() - interval '13 months';

-- Verification (expect every row ok = true):
with checks(check_name, ok) as (
  values
    ('table exists', to_regclass('public.journey_events') is not null),
    ('rls enabled', (select relrowsecurity from pg_class where oid = 'public.journey_events'::regclass)),
    ('no policies', not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'journey_events')),
    ('anon has no access', not has_table_privilege('anon', 'public.journey_events', 'select, insert, update, delete')),
    ('authenticated has no access', not has_table_privilege('authenticated', 'public.journey_events', 'select, insert, update, delete')),
    ('service_role can insert', has_table_privilege('service_role', 'public.journey_events', 'insert')),
    ('service_role cannot update', not has_table_privilege('service_role', 'public.journey_events', 'update')),
    ('dedupe key unique', exists (select 1 from pg_constraint where conname = 'journey_events_dedupe_key_key'))
)
select check_name, ok from checks order by ok, check_name;
