-- Rollback for payment_authorizations_amount_mismatch_index.sql.
--
-- Restores the previous payment_authorizations_active_reference_idx (every status it protected
-- before), removing only 'amount_mismatch'. The restored index protects a subset of the current
-- one, so it cannot fail on existing rows. No row is modified.
--
-- Same safety pattern as the migration: one transaction; the live index must exactly equal the
-- expanded index (compared with known-good reference indexes on an empty temporary table, not by
-- reading status names), otherwise nothing changes; the old index is replaced only after the new
-- one exists; re-runnable (does nothing if the previous index is already in place).
-- Locks: writes are blocked while it runs; DROP INDEX also blocks READS from that moment until
-- COMMIT (milliseconds). lock_timeout (5s) bounds every wait; on timeout everything rolls back.
--
-- Order: roll back (redeploy the previous) backend first only if you also want to drop the
-- application-level amount_mismatch check; this index can stay in place with either backend.
-- Rolling it back reopens the narrow concurrency gap the migration closed.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

lock table public.payment_authorizations in share row exclusive mode;

create temp table ra01_index_shape (like public.payment_authorizations) on commit drop;
create unique index ra01_shape_previous on ra01_index_shape (reference_id)
  where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain');
create unique index ra01_shape_expanded on ra01_index_shape (reference_id)
  where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain', 'amount_mismatch');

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
  v_live regclass := to_regclass('public.payment_authorizations_active_reference_idx');
begin
  if v_live is null then
    raise exception 'payment_authorizations_active_reference_idx is missing. Nothing changed.';
  end if;

  if pg_temp.ra01_index_matches(v_live, 'pg_temp.ra01_shape_previous') then
    raise notice 'payment_authorizations_active_reference_idx already is the previous index. Nothing changed.';
    return;
  end if;
  if not pg_temp.ra01_index_matches(v_live, 'pg_temp.ra01_shape_expanded') then
    raise exception 'payment_authorizations_active_reference_idx is not the expanded index (%). Nothing changed.', pg_get_indexdef(v_live);
  end if;
  if to_regclass('public.payment_authorizations_active_reference_idx_old') is not null then
    raise exception 'A leftover payment_authorizations_active_reference_idx_old exists. Nothing changed.';
  end if;

  create unique index payment_authorizations_active_reference_idx_old
    on public.payment_authorizations (reference_id)
    where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain');
  drop index public.payment_authorizations_active_reference_idx;
  alter index public.payment_authorizations_active_reference_idx_old rename to payment_authorizations_active_reference_idx;

  if not pg_temp.ra01_index_matches('public.payment_authorizations_active_reference_idx', 'pg_temp.ra01_shape_previous') then
    raise exception 'Post-check failed (%). Rolled back.', pg_get_indexdef('public.payment_authorizations_active_reference_idx'::regclass);
  end if;
end $$;

drop function pg_temp.ra01_index_matches(regclass, regclass);

commit;
