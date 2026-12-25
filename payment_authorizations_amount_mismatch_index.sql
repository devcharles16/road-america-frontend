-- RA-01 Phase 2B: an unresolved amount_mismatch holds the booking's one active-attempt slot.
--
-- Why: an amount_mismatch row is a live Stripe hold the booking does not accept (the authorized
-- amount differs from the current price). The application refuses another checkout while it
-- exists, but only the database can close the race in which a checkout passes that check while
-- the attempt is still 'pending' and the webhook then turns it into 'amount_mismatch'. Adding
-- 'amount_mismatch' to payment_authorizations_active_reference_idx makes a second active attempt
-- for that booking impossible at the database level.
--
-- What changes: the partial unique index predicate only. Every currently protected status is kept;
-- 'amount_mismatch' is added. No row is modified. No table, column or constraint changes (the
-- status check already allows 'amount_mismatch').
--
-- How the live index is validated: not by reading status names out of its definition (an extra
-- condition such as "AND amount_cents > 100000" would pass that). Instead, known-good reference
-- indexes are built in this transaction on an empty temporary copy of the table's columns, and
-- the live index must equal one of them in every respect that affects protection: table, unique,
-- key column(s), operator classes, collations, ordering options, no expressions or included
-- columns, null handling, valid/ready/live/not deferrable, and the complete predicate as
-- PostgreSQL itself normalizes it (pg_get_expr). Anything else is refused, changing nothing. The
-- comparison is exact, so an index whose statuses are listed in a different order is also
-- refused (safe: it means the index is not the one this was written against).
--
-- Safety:
--   - One transaction. The new index is built under a temporary name, the old one is dropped and
--     the new one renamed, all before COMMIT. Other sessions see either the old index or the new
--     one, never neither. Any failure rolls everything back and leaves the old index in place.
--   - Locks: payment_authorizations is locked against writes (SHARE ROW EXCLUSIVE; reads
--     continue) while the checks run and the new index is built. DROP INDEX then needs an ACCESS
--     EXCLUSIVE lock on the table, which also blocks READS from that moment until COMMIT (the
--     rename and post-check, normally milliseconds). While it waits for that lock, new readers
--     queue behind it. lock_timeout (5s) bounds every wait: if it cannot get a lock in time it
--     fails and rolls back, leaving everything as it was; run it again at a quieter moment.
--   - Pre-flight: refuses, changing nothing, if any booking already has more than one row in the
--     widened set (lists them).
--   - Re-runnable: if the live index already is the expanded index, it does nothing.
--   - Temporary objects only (a temp table dropped at commit and a session function dropped
--     before commit); nothing else is created.
--
-- Deployment order: run this BEFORE or AFTER deploying the Phase 2B backend; both orders are safe.
--   - Previous backend + this index: a checkout that would create a second attempt beside an
--     amount_mismatch row is rejected by the index; the previous code already handles that
--     rejection (it expires the new Checkout Session and answers "already in progress").
--   - Phase 2B backend before this index: the application check blocks checkout; only the narrow
--     race described above stays open until this runs.
--   Recommended: run this first, at a quiet time, then deploy the backend.
-- Verify: payment_authorizations_amount_mismatch_index_verify.sql (changes nothing).
-- Rollback: payment_authorizations_amount_mismatch_index_rollback.sql.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

lock table public.payment_authorizations in share row exclusive mode;

-- Known-good shapes, on an empty temporary table with the same columns.
create temp table ra01_index_shape (like public.payment_authorizations) on commit drop;
create unique index ra01_shape_previous on ra01_index_shape (reference_id)
  where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain');
create unique index ra01_shape_expanded on ra01_index_shape (reference_id)
  where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain', 'amount_mismatch');

-- True when p_index is a valid unique index on public.payment_authorizations identical in
-- structure and complete predicate to p_reference.
create function pg_temp.ra01_index_matches(p_index regclass, p_reference regclass)
returns boolean language sql stable as $fn$
  with shape as (
    select x.indexrelid, x.indrelid, x.indisunique, x.indisvalid, x.indisready, x.indislive, x.indimmediate,
           x.indnatts, x.indnkeyatts,
           x.indclass::text as opclasses, x.indcollation::text as collations, x.indoption::text as options,
           x.indexprs is null as no_expressions,
           coalesce((to_jsonb(x) ->> 'indnullsnotdistinct')::boolean, false) as nulls_not_distinct,
           pg_get_expr(x.indpred, x.indrelid) as predicate,
           (select array_agg(a.attname::text order by k.ord)
              from unnest(x.indkey::int2[]) with ordinality as k(attnum, ord)
              join pg_attribute a on a.attrelid = x.indrelid and a.attnum = k.attnum) as key_columns,
           c.relam
    from pg_index x
    join pg_class c on c.oid = x.indexrelid
    where x.indexrelid in (p_index, p_reference)
  )
  select coalesce((
    select i.indrelid = 'public.payment_authorizations'::regclass
       and i.indisunique and i.indisvalid and i.indisready and i.indislive and i.indimmediate
       and i.indisunique = r.indisunique
       and i.indnatts = r.indnatts and i.indnkeyatts = r.indnkeyatts
       and i.opclasses = r.opclasses and i.collations = r.collations and i.options = r.options
       and i.no_expressions and r.no_expressions
       and i.nulls_not_distinct = r.nulls_not_distinct
       and i.predicate is not null and i.predicate = r.predicate
       and i.key_columns = r.key_columns
       and i.relam = r.relam
    from shape i, shape r
    where i.indexrelid = p_index and r.indexrelid = p_reference
  ), false);
$fn$;

do $$
declare
  v_offenders text;
  v_live regclass := to_regclass('public.payment_authorizations_active_reference_idx');
begin
  if v_live is null then
    raise exception 'payment_authorizations_active_reference_idx is missing. Nothing changed.';
  end if;

  if pg_temp.ra01_index_matches(v_live, 'pg_temp.ra01_shape_expanded') then
    raise notice 'payment_authorizations_active_reference_idx already is the expanded index. Nothing changed.';
    return;
  end if;
  if not pg_temp.ra01_index_matches(v_live, 'pg_temp.ra01_shape_previous') then
    raise exception 'payment_authorizations_active_reference_idx is not the expected index (%). Nothing changed.', pg_get_indexdef(v_live);
  end if;
  if to_regclass('public.payment_authorizations_active_reference_idx_new') is not null then
    raise exception 'A leftover payment_authorizations_active_reference_idx_new exists. Nothing changed.';
  end if;

  -- Pre-flight: no booking may already have two rows in the widened set.
  select string_agg(reference_id || ' (' || statuses || ')', ', ' order by reference_id)
  into v_offenders
  from (
    select reference_id, string_agg(status || ' #' || id, ', ' order by id) as statuses
    from public.payment_authorizations
    where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain', 'amount_mismatch')
    group by reference_id
    having count(*) > 1
  ) t;
  if v_offenders is not null then
    raise exception 'Cannot add amount_mismatch to payment_authorizations_active_reference_idx; resolve these bookings first: %. Nothing changed.', v_offenders;
  end if;

  create unique index payment_authorizations_active_reference_idx_new
    on public.payment_authorizations (reference_id)
    where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain', 'amount_mismatch');
  drop index public.payment_authorizations_active_reference_idx;
  alter index public.payment_authorizations_active_reference_idx_new rename to payment_authorizations_active_reference_idx;

  -- Post-check inside the same transaction: anything unexpected rolls the whole change back.
  if not pg_temp.ra01_index_matches('public.payment_authorizations_active_reference_idx', 'pg_temp.ra01_shape_expanded') then
    raise exception 'Post-check failed (%). Rolled back.', pg_get_indexdef('public.payment_authorizations_active_reference_idx'::regclass);
  end if;
end $$;

drop function pg_temp.ra01_index_matches(regclass, regclass);

commit;
