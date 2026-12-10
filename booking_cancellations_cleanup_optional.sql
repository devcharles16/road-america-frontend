-- OPTIONAL database cleanup for booking_cancellations_setup.sql. NOT part of a normal rollback.
--
-- Normal rollback of the cancellation feature = redeploy the previous server code. No database
-- change is needed: everything booking_cancellations_setup.sql added is additive, and the previous
-- code never reads the new table, statuses or functions.
--
-- Run this only if you also want the database objects gone, and only AFTER the previous server
-- code is live. While the cancellation code is deployed, the capture endpoint, checkout creation,
-- the Stripe webhook and the cancellation endpoint all depend on these objects; removing them
-- would make those requests fail (no money would move, but customers could not pay and holds
-- would not be recorded).
--
-- Required acknowledgement, in the same session, immediately before this script:
--   set ra.previous_code_deployed = 'confirmed';
-- Without it this script refuses to run. It also refuses while any payment_authorizations row is
-- in a cancellation state. booking_cancellations is renamed, not dropped, so its history is kept.

begin;

do $$
begin
  if coalesce(current_setting('ra.previous_code_deployed', true), '') <> 'confirmed' then
    raise exception 'Refusing to run: first confirm the previous server code (without cancellation support) is deployed, then run: set ra.previous_code_deployed = ''confirmed'';';
  end if;
  if exists (select 1 from public.payment_authorizations where status in ('canceling', 'cancel_uncertain')) then
    raise exception 'Rows in canceling/cancel_uncertain exist; resolve them in Stripe and update their status first.';
  end if;
end $$;

drop function if exists public.begin_capture_unless_canceled(text);
drop function if exists public.record_cancellation_request(text, text);

drop index if exists public.payment_authorizations_active_reference_idx;
create unique index payment_authorizations_active_reference_idx
  on public.payment_authorizations (reference_id)
  where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain');

alter table public.payment_authorizations drop constraint if exists payment_authorizations_status_check;
alter table public.payment_authorizations
  add constraint payment_authorizations_status_check
  check (status in (
    'pending', 'authorized', 'canceled', 'expired', 'failed', 'amount_mismatch', 'duplicate_canceled',
    'capturing', 'captured', 'capture_failed', 'capture_uncertain'
  ));

alter table if exists public.booking_cancellations rename to booking_cancellations_rolled_back;

commit;
