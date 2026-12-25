-- Checks for payment_authorizations_amount_mismatch_index.sql. Changes nothing: everything runs in
-- one transaction that is rolled back (the reference indexes below are on an empty temporary
-- table and disappear with it).

begin;

create temp table ra01_index_shape (like public.payment_authorizations) on commit drop;
create unique index ra01_shape_previous on ra01_index_shape (reference_id)
  where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain');
create unique index ra01_shape_expanded on ra01_index_shape (reference_id)
  where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain', 'amount_mismatch');

-- Same comparison as the migration: structure and complete PostgreSQL-normalized predicate.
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

-- 1. The live index. Expected after the migration: is_expanded_index = true,
--    is_previous_index = false. (Before the migration, or after the rollback: the reverse.)
--    Both false means the live index is neither known-good definition: investigate.
select to_regclass('public.payment_authorizations_active_reference_idx') is not null as index_exists,
       coalesce(pg_temp.ra01_index_matches(to_regclass('public.payment_authorizations_active_reference_idx'), 'pg_temp.ra01_shape_expanded'), false) as is_expanded_index,
       coalesce(pg_temp.ra01_index_matches(to_regclass('public.payment_authorizations_active_reference_idx'), 'pg_temp.ra01_shape_previous'), false) as is_previous_index,
       pg_get_indexdef(to_regclass('public.payment_authorizations_active_reference_idx')) as definition;

-- 2. No leftover temporary index from an interrupted run. Expected: no rows.
select relname from pg_class
where relnamespace = 'public'::regnamespace
  and relname in ('payment_authorizations_active_reference_idx_new', 'payment_authorizations_active_reference_idx_old');

-- 3. No booking has more than one active row. Expected: no rows.
select reference_id, count(*) as active_rows, string_agg(status || ' #' || id, ', ' order by id) as rows
from public.payment_authorizations
where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain',
                 'canceling', 'cancel_uncertain', 'amount_mismatch')
group by reference_id
having count(*) > 1;

-- 4. Unresolved amount mismatches, for staff awareness (no customer details).
select id, reference_id, package, amount_cents, stripe_payment_intent_id, capture_before, status_reason, updated_at
from public.payment_authorizations
where status = 'amount_mismatch'
order by updated_at desc;

rollback;
