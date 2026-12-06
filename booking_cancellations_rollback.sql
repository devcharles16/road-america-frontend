-- Rollback for booking_cancellations_setup.sql. Deploy the previous server code FIRST
-- (the cancellation endpoint and the capture claim call the functions removed here).
--
-- Refuses to run while any payment_authorizations row is in a cancellation state, so no row is
-- left with a status the restored constraint would reject. Resolve those rows first (check the
-- PaymentIntent in Stripe, then set the row to 'canceled'/'expired'/'captured' accordingly).
-- booking_cancellations is kept (renamed) rather than dropped, so its history is preserved.

begin;

do $$
begin
  if exists (select 1 from public.payment_authorizations where status in ('canceling', 'cancel_uncertain')) then
    raise exception 'Rows in canceling/cancel_uncertain exist; resolve them before rolling back.';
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
