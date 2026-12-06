-- Booking cancellation (HubSpot "Cancellation Request" = Cancel) and payment-hold release.
-- Run after payment_authorizations_capture.sql, and BEFORE deploying the server code that uses it
-- (that code calls begin_capture_unless_canceled() for every capture).
-- Rollback: redeploy the previous code; no database change is needed (everything here is
-- additive). Optional cleanup afterwards: booking_cancellations_cleanup_optional.sql.
--
-- What this adds:
--   1. public.booking_cancellations — one row per reference that staff asked to cancel. Its
--      existence is what blocks any further capture or new card authorization for that booking.
--      It also records the last processing result so a retry never repeats a financial action.
--   2. Two payment_authorizations states used only by the cancellation flow:
--        'canceling'        — the release of this hold is being processed (claimed via
--                             UPDATE ... WHERE status = 'authorized', the same row-claim pattern
--                             capture uses, so capture and release can never both win a row);
--        'cancel_uncertain' — Stripe could not confirm the release; a retry re-checks Stripe
--                             (retrieve first) before doing anything.
--      Both join the active-reference unique index, like 'capturing'/'capture_uncertain'.
--   3. record_cancellation_request() and begin_capture_unless_canceled(), which take the same
--      transaction-scoped advisory lock per reference. A capture claim and a cancellation request
--      for the same booking are therefore serialized: either the capture claimed the hold first
--      (the cancellation then sees 'capturing' and reconciles the real outcome), or the
--      cancellation was recorded first (the capture is refused before Stripe is called).
--
-- Transactional and safe to re-run. No existing row is modified; no DROP TABLE/DELETE/TRUNCATE.

begin;

-- ---------------------------------------------------------------------
-- 0. Pre-flight for the widened active index (same check as earlier migrations).
do $$
declare
  v_offenders text;
begin
  select string_agg(reference_id || ' (' || cnt || ' active rows)', ', ')
  into v_offenders
  from (
    select reference_id, count(*) as cnt
    from public.payment_authorizations
    where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain')
    group by reference_id
    having count(*) > 1
  ) t;
  if v_offenders is not null then
    raise exception 'Cannot widen payment_authorizations_active_reference_idx: %', v_offenders;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 1. Status values (strict superset of the current list).
alter table public.payment_authorizations drop constraint if exists payment_authorizations_status_check;
alter table public.payment_authorizations
  add constraint payment_authorizations_status_check
  check (status in (
    'pending', 'authorized', 'canceled', 'expired', 'failed', 'amount_mismatch', 'duplicate_canceled',
    'capturing', 'captured', 'capture_failed', 'capture_uncertain',
    'canceling', 'cancel_uncertain'
  ));

drop index if exists public.payment_authorizations_active_reference_idx;
create unique index payment_authorizations_active_reference_idx
  on public.payment_authorizations (reference_id)
  where status in ('pending', 'authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain');

-- ---------------------------------------------------------------------
-- 2. Cancellation requests.
create table if not exists public.booking_cancellations (
  reference_id text primary key references public.quotes(reference_id),
  hubspot_ticket_id text,
  requested_at timestamptz not null default now(),
  last_requested_at timestamptz not null default now(),
  request_count integer not null default 1,

  -- Last payment-handling result (see server/utils/cancellationPayment.js for the values).
  -- Final values are reused on retry without calling Stripe again.
  payment_outcome text,
  payment_detail text,
  payment_authorization_id bigint references public.payment_authorizations(id),
  payment_resolved_at timestamptz,

  -- Last Central Dispatch / carrier assessment and overall result.
  listing_outcome text,
  cancellation_status text check (cancellation_status in ('in_progress', 'action_required', 'completed')),
  completed_at timestamptz,
  hubspot_synced_at timestamptz,
  last_error text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.booking_cancellations enable row level security;
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'booking_cancellations'
      and policyname = 'Admins and employees can read booking cancellations'
  ) then
    create policy "Admins and employees can read booking cancellations" on public.booking_cancellations
      for select to authenticated
      using (exists (select 1 from public.profiles where profiles.id = auth.uid() and profiles.role in ('admin', 'employee')));
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 3. Serialized entry points (service role only).
create or replace function public.record_cancellation_request(p_reference_id text, p_ticket_id text)
returns jsonb as $$
declare
  v_row public.booking_cancellations;
begin
  perform pg_advisory_xact_lock(hashtext('payment:' || p_reference_id));

  insert into public.booking_cancellations (reference_id, hubspot_ticket_id)
  values (p_reference_id, p_ticket_id)
  on conflict (reference_id) do update
    set last_requested_at = now(),
        request_count = public.booking_cancellations.request_count + 1,
        hubspot_ticket_id = coalesce(public.booking_cancellations.hubspot_ticket_id, excluded.hubspot_ticket_id),
        updated_at = now()
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$ language plpgsql;

create or replace function public.begin_capture_unless_canceled(p_reference_id text)
returns jsonb as $$
declare
  v_claimed record;
begin
  perform pg_advisory_xact_lock(hashtext('payment:' || p_reference_id));

  if exists (select 1 from public.booking_cancellations where reference_id = p_reference_id) then
    return jsonb_build_object('blocked', true, 'claimed', null);
  end if;

  update public.payment_authorizations
  set status = 'capturing', updated_at = now()
  where reference_id = p_reference_id and status = 'authorized'
  returning id, package, amount_cents, stripe_payment_intent_id into v_claimed;

  if not found then
    return jsonb_build_object('blocked', false, 'claimed', null);
  end if;
  return jsonb_build_object('blocked', false, 'claimed', to_jsonb(v_claimed));
end;
$$ language plpgsql;

revoke execute on function public.record_cancellation_request(text, text) from public, anon, authenticated;
grant execute on function public.record_cancellation_request(text, text) to service_role;
revoke execute on function public.begin_capture_unless_canceled(text) from public, anon, authenticated;
grant execute on function public.begin_capture_unless_canceled(text) to service_role;

-- ---------------------------------------------------------------------
-- Verification.
do $$
declare
  v_def text;
  v_index_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
  where conrelid = 'public.payment_authorizations'::regclass and conname = 'payment_authorizations_status_check';
  if v_def not like '%canceling%' or v_def not like '%cancel_uncertain%' then
    raise exception 'payment_authorizations_status_check missing cancellation states: %', v_def;
  end if;
  select indexdef into v_index_def from pg_indexes
  where schemaname = 'public' and indexname = 'payment_authorizations_active_reference_idx';
  if v_index_def not like '%canceling%' then
    raise exception 'payment_authorizations_active_reference_idx does not cover canceling: %', v_index_def;
  end if;
  if to_regclass('public.booking_cancellations') is null then
    raise exception 'booking_cancellations was not created.';
  end if;
end $$;

commit;
