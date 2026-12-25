-- RA-01 Phase 1: record Stripe's actual authorization deadline.
--
-- Adds one nullable column, payment_authorizations.capture_before: the time
-- Stripe reports for an uncaptured card authorization to be released
-- automatically (Charge.payment_method_details.card.capture_before, a Unix
-- timestamp in seconds, stored here as timestamptz in UTC).
--
-- Set only by the Stripe webhook when an authorization is first recorded
-- (checkout.session.completed), and only when Stripe actually supplies a
-- valid value. NULL means "Stripe did not provide a deadline" — it is never
-- filled with an estimate. expires_at_estimate (authorized_at + 7 days) is
-- unchanged and keeps its existing meaning.
--
-- Nothing reads this column yet: it does not affect capture, cancellation,
-- renewal, pricing or anything customer-facing.
--
-- Additive and safe to run more than once: ADD COLUMN IF NOT EXISTS only.
-- No existing row is updated (existing rows stay NULL; no backfill).
-- No DROP, DELETE, TRUNCATE, constraint, index or policy change.
-- Existing RLS on payment_authorizations (admin/employee read, service-role
-- write) applies to the new column automatically.
--
-- Deployment order: run this BEFORE deploying the backend change. The
-- backend also tolerates the column being absent (it records the
-- authorization without the deadline and logs a warning), so either order
-- is safe, but running this first means no deadline is missed.
--
-- Rollback: payment_authorizations_capture_before_rollback.sql.

alter table public.payment_authorizations
  add column if not exists capture_before timestamptz;

comment on column public.payment_authorizations.capture_before is
  'Stripe-reported deadline to capture this authorization (Charge.payment_method_details.card.capture_before, UTC). NULL when Stripe did not provide one. Not an estimate; see expires_at_estimate for the 7-day estimate.';

-- Verification: fails loudly if the column is missing or has the wrong type.
do $$
declare
  v_type text;
  v_nullable text;
begin
  select data_type, is_nullable into v_type, v_nullable
  from information_schema.columns
  where table_schema = 'public' and table_name = 'payment_authorizations' and column_name = 'capture_before';

  if v_type is null then
    raise exception 'payment_authorizations.capture_before was not created.';
  end if;
  if v_type <> 'timestamp with time zone' then
    raise exception 'payment_authorizations.capture_before has type %, expected timestamp with time zone. Review before deploying the backend.', v_type;
  end if;
  if v_nullable <> 'YES' then
    raise exception 'payment_authorizations.capture_before must be nullable.';
  end if;
end $$;
