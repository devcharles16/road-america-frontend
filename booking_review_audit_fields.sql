-- Booking review audit: record which fields triggered a review.
--
-- Run after booking_details_setup.sql (and after security_lockdown_2026_12_16.sql).
-- Replaces upsert_booking_details() with the same signature, return columns,
-- locking, comparison, statuses and grants. The only change: each
-- 'review_flagged' audit entry now carries mismatched_fields, the list of
-- compared fields that differ (pickup/delivery city, state and ZIP, vehicle
-- availability date, special instructions), so staff can see in Admin →
-- Bookings → Audit history why a booking is on hold. Which bookings go to
-- review is unchanged. Existing rows and audit entries are not modified.
-- Rollback: booking_review_audit_fields_rollback.sql.

begin;

create or replace function public.upsert_booking_details(
  p_reference_id text,
  p_pickup_address text,
  p_pickup_unit text,
  p_pickup_city text,
  p_pickup_state text,
  p_pickup_zip text,
  p_pickup_contact_name text,
  p_pickup_contact_phone text,
  p_delivery_address text,
  p_delivery_unit text,
  p_delivery_city text,
  p_delivery_state text,
  p_delivery_zip text,
  p_delivery_contact_name text,
  p_delivery_contact_phone text,
  p_vehicle_available_date date,
  p_special_instructions text,
  p_terms_version text,
  p_now timestamptz,
  p_actor_type text default 'customer',
  p_actor_id uuid default null
)
returns table (
  out_status text,
  out_material_change_detected boolean,
  out_previous_status text,
  out_just_entered_review boolean,
  out_locked boolean,
  out_pending_customer_confirmation boolean,
  out_revision bigint
)
language plpgsql
as $$
declare
  v_quoted_pickup_city text;
  v_quoted_pickup_state text;
  v_quoted_delivery_city text;
  v_quoted_delivery_state text;
  v_existing public.booking_details;
  v_match boolean;
  v_new_status text;
  v_pending_confirmation boolean;
  v_new_revision bigint;
  v_mismatch text[];
begin
  if p_actor_type not in ('customer', 'employee') then
    raise exception 'upsert_booking_details: p_actor_type must be customer or employee, got %', p_actor_type;
  end if;

  -- Lock point 1: the parent quotes row (see file header).
  select pickup_city, pickup_state, delivery_city, delivery_state
  into v_quoted_pickup_city, v_quoted_pickup_state, v_quoted_delivery_city, v_quoted_delivery_state
  from public.quotes
  where reference_id = p_reference_id
  for update;

  if not found then
    raise exception 'upsert_booking_details: no quote found for reference_id %', p_reference_id;
  end if;

  -- Lock point 2: the existing booking_details row, if any (see file header).
  select * into v_existing from public.booking_details where reference_id = p_reference_id for update;

  if v_existing.reference_id is not null and v_existing.status not in ('ready_for_payment', 'review_required') then
    return query select
      v_existing.status, null::boolean, v_existing.status, false, true,
      v_existing.pending_customer_confirmation, v_existing.revision;
    return;
  end if;

  if v_existing.reference_id is null then
    -- First submission: city/state checked against the real quote; zip,
    -- availability date, and special instructions have no earlier source
    -- to compare against, so they trivially establish their own baseline.
    v_match :=
      lower(trim(p_pickup_city)) = lower(trim(v_quoted_pickup_city))
      and lower(trim(p_pickup_state)) = lower(trim(v_quoted_pickup_state))
      and lower(trim(p_delivery_city)) = lower(trim(v_quoted_delivery_city))
      and lower(trim(p_delivery_state)) = lower(trim(v_quoted_delivery_state));

    -- For the audit entry only: which of the compared fields differ.
    v_mismatch := array_remove(array[
      case when lower(trim(p_pickup_city)) is distinct from lower(trim(v_quoted_pickup_city)) then 'pickup_city' end,
      case when lower(trim(p_pickup_state)) is distinct from lower(trim(v_quoted_pickup_state)) then 'pickup_state' end,
      case when lower(trim(p_delivery_city)) is distinct from lower(trim(v_quoted_delivery_city)) then 'delivery_city' end,
      case when lower(trim(p_delivery_state)) is distinct from lower(trim(v_quoted_delivery_state)) then 'delivery_state' end
    ], null);

    v_new_status := case when v_match then 'ready_for_payment' else 'review_required' end;
    v_pending_confirmation := case
      when v_match then false
      when p_actor_type = 'employee' then true
      else false
    end;
    v_new_revision := 1;

    insert into public.booking_details (
      reference_id, pickup_address, pickup_unit, pickup_city, pickup_state, pickup_zip,
      pickup_contact_name, pickup_contact_phone,
      delivery_address, delivery_unit, delivery_city, delivery_state, delivery_zip,
      delivery_contact_name, delivery_contact_phone,
      vehicle_available_date, special_instructions, terms_version, terms_accepted_at,
      status, revision,
      quoted_pickup_city, quoted_pickup_state, quoted_delivery_city, quoted_delivery_state,
      baseline_pickup_zip, baseline_delivery_zip, baseline_vehicle_available_date, baseline_special_instructions,
      material_change_detected, review_notified_at, pending_customer_confirmation, updated_at
    ) values (
      p_reference_id, p_pickup_address, p_pickup_unit, p_pickup_city, p_pickup_state, p_pickup_zip,
      p_pickup_contact_name, p_pickup_contact_phone,
      p_delivery_address, p_delivery_unit, p_delivery_city, p_delivery_state, p_delivery_zip,
      p_delivery_contact_name, p_delivery_contact_phone,
      p_vehicle_available_date, p_special_instructions, p_terms_version, p_now,
      v_new_status, v_new_revision,
      v_quoted_pickup_city, v_quoted_pickup_state, v_quoted_delivery_city, v_quoted_delivery_state,
      p_pickup_zip, p_delivery_zip, p_vehicle_available_date, p_special_instructions,
      not v_match,
      case when not v_match then p_now else null end,
      v_pending_confirmation,
      p_now
    );

    if not v_match then
      insert into public.booking_audit_log (reference_id, action, performed_by, details)
      values (
        p_reference_id, 'review_flagged', p_actor_id,
        jsonb_build_object('reason', 'initial submission does not match quoted route', 'actor_type', p_actor_type, 'revision', v_new_revision, 'mismatched_fields', to_jsonb(v_mismatch))
      );
    end if;

    if p_actor_type = 'employee' then
      insert into public.booking_audit_log (reference_id, action, performed_by, details)
      values (
        p_reference_id, 'employee_edit', p_actor_id,
        jsonb_build_object('revision', v_new_revision, 'previous', null, 'updated', jsonb_build_object(
          'pickup_address', p_pickup_address, 'pickup_unit', p_pickup_unit,
          'pickup_city', p_pickup_city, 'pickup_state', p_pickup_state, 'pickup_zip', p_pickup_zip,
          'pickup_contact_name', p_pickup_contact_name, 'pickup_contact_phone', p_pickup_contact_phone,
          'delivery_address', p_delivery_address, 'delivery_unit', p_delivery_unit,
          'delivery_city', p_delivery_city, 'delivery_state', p_delivery_state, 'delivery_zip', p_delivery_zip,
          'delivery_contact_name', p_delivery_contact_name, 'delivery_contact_phone', p_delivery_contact_phone,
          'vehicle_available_date', p_vehicle_available_date, 'special_instructions', p_special_instructions
        ))
      );
    end if;

    return query select v_new_status, (not v_match), null::text, (not v_match), false, v_pending_confirmation, v_new_revision;
    return;
  end if;

  -- Subsequent submission: city/state/zip against quoted-or-approved;
  -- availability date and special instructions against baseline-or-approved.
  v_match :=
    (
      lower(trim(p_pickup_city)) = lower(trim(v_existing.quoted_pickup_city))
      and lower(trim(p_pickup_state)) = lower(trim(v_existing.quoted_pickup_state))
      and lower(trim(p_delivery_city)) = lower(trim(v_existing.quoted_delivery_city))
      and lower(trim(p_delivery_state)) = lower(trim(v_existing.quoted_delivery_state))
      and lower(trim(p_pickup_zip)) = lower(trim(v_existing.baseline_pickup_zip))
      and lower(trim(p_delivery_zip)) = lower(trim(v_existing.baseline_delivery_zip))
      and p_vehicle_available_date = v_existing.baseline_vehicle_available_date
      and coalesce(trim(p_special_instructions), '') = coalesce(trim(v_existing.baseline_special_instructions), '')
    )
    or (
      v_existing.approved_pickup_city is not null
      and lower(trim(p_pickup_city)) = lower(trim(v_existing.approved_pickup_city))
      and lower(trim(p_pickup_state)) = lower(trim(v_existing.approved_pickup_state))
      and lower(trim(p_delivery_city)) = lower(trim(v_existing.approved_delivery_city))
      and lower(trim(p_delivery_state)) = lower(trim(v_existing.approved_delivery_state))
      and lower(trim(p_pickup_zip)) = lower(trim(coalesce(v_existing.approved_pickup_zip, v_existing.baseline_pickup_zip)))
      and lower(trim(p_delivery_zip)) = lower(trim(coalesce(v_existing.approved_delivery_zip, v_existing.baseline_delivery_zip)))
      and p_vehicle_available_date = coalesce(v_existing.approved_vehicle_available_date, v_existing.baseline_vehicle_available_date)
      and coalesce(trim(p_special_instructions), '') = coalesce(trim(coalesce(v_existing.approved_special_instructions, v_existing.baseline_special_instructions)), '')
    );

  -- For the audit entry only: which of the compared fields differ.
  if v_existing.approved_pickup_city is not null then
    v_mismatch := array_remove(array[
      case when lower(trim(p_pickup_city)) is distinct from lower(trim(v_existing.approved_pickup_city)) then 'pickup_city' end,
      case when lower(trim(p_pickup_state)) is distinct from lower(trim(v_existing.approved_pickup_state)) then 'pickup_state' end,
      case when lower(trim(p_delivery_city)) is distinct from lower(trim(v_existing.approved_delivery_city)) then 'delivery_city' end,
      case when lower(trim(p_delivery_state)) is distinct from lower(trim(v_existing.approved_delivery_state)) then 'delivery_state' end,
      case when lower(trim(p_pickup_zip)) is distinct from lower(trim(coalesce(v_existing.approved_pickup_zip, v_existing.baseline_pickup_zip))) then 'pickup_zip' end,
      case when lower(trim(p_delivery_zip)) is distinct from lower(trim(coalesce(v_existing.approved_delivery_zip, v_existing.baseline_delivery_zip))) then 'delivery_zip' end,
      case when p_vehicle_available_date is distinct from coalesce(v_existing.approved_vehicle_available_date, v_existing.baseline_vehicle_available_date) then 'vehicle_available_date' end,
      case when coalesce(trim(p_special_instructions), '') <> coalesce(trim(coalesce(v_existing.approved_special_instructions, v_existing.baseline_special_instructions)), '') then 'special_instructions' end
    ], null);
  else
    v_mismatch := array_remove(array[
      case when lower(trim(p_pickup_city)) is distinct from lower(trim(v_existing.quoted_pickup_city)) then 'pickup_city' end,
      case when lower(trim(p_pickup_state)) is distinct from lower(trim(v_existing.quoted_pickup_state)) then 'pickup_state' end,
      case when lower(trim(p_delivery_city)) is distinct from lower(trim(v_existing.quoted_delivery_city)) then 'delivery_city' end,
      case when lower(trim(p_delivery_state)) is distinct from lower(trim(v_existing.quoted_delivery_state)) then 'delivery_state' end,
      case when lower(trim(p_pickup_zip)) is distinct from lower(trim(v_existing.baseline_pickup_zip)) then 'pickup_zip' end,
      case when lower(trim(p_delivery_zip)) is distinct from lower(trim(v_existing.baseline_delivery_zip)) then 'delivery_zip' end,
      case when p_vehicle_available_date is distinct from v_existing.baseline_vehicle_available_date then 'vehicle_available_date' end,
      case when coalesce(trim(p_special_instructions), '') <> coalesce(trim(v_existing.baseline_special_instructions), '') then 'special_instructions' end
    ], null);
  end if;

  v_new_status := case when v_match then 'ready_for_payment' else 'review_required' end;
  v_pending_confirmation := case
    when v_match then false
    when p_actor_type = 'employee' then true
    else coalesce(v_existing.pending_customer_confirmation, false)
  end;
  v_new_revision := v_existing.revision + 1;

  update public.booking_details bd set
    pickup_address = p_pickup_address,
    pickup_unit = p_pickup_unit,
    pickup_city = p_pickup_city,
    pickup_state = p_pickup_state,
    pickup_zip = p_pickup_zip,
    pickup_contact_name = p_pickup_contact_name,
    pickup_contact_phone = p_pickup_contact_phone,
    delivery_address = p_delivery_address,
    delivery_unit = p_delivery_unit,
    delivery_city = p_delivery_city,
    delivery_state = p_delivery_state,
    delivery_zip = p_delivery_zip,
    delivery_contact_name = p_delivery_contact_name,
    delivery_contact_phone = p_delivery_contact_phone,
    vehicle_available_date = p_vehicle_available_date,
    special_instructions = p_special_instructions,
    terms_version = p_terms_version,
    terms_accepted_at = p_now,
    status = v_new_status,
    revision = v_new_revision,
    material_change_detected = not v_match,
    review_notified_at = case
      when v_existing.status <> 'review_required' and v_new_status = 'review_required'
      then p_now
      else v_existing.review_notified_at
    end,
    pending_customer_confirmation = v_pending_confirmation,
    updated_at = p_now
  where bd.reference_id = p_reference_id;

  if v_existing.status <> 'review_required' and v_new_status = 'review_required' then
    insert into public.booking_audit_log (reference_id, action, performed_by, details)
    values (
      p_reference_id, 'review_flagged', p_actor_id,
      jsonb_build_object('reason', 'resubmission does not match quoted or approved terms', 'actor_type', p_actor_type, 'revision', v_new_revision, 'mismatched_fields', to_jsonb(v_mismatch))
    );
  end if;

  if p_actor_type = 'employee' then
    insert into public.booking_audit_log (reference_id, action, performed_by, details)
    values (
      p_reference_id, 'employee_edit', p_actor_id,
      jsonb_build_object('revision', v_new_revision, 'previous', jsonb_build_object(
        'pickup_address', v_existing.pickup_address, 'pickup_unit', v_existing.pickup_unit,
        'pickup_city', v_existing.pickup_city, 'pickup_state', v_existing.pickup_state, 'pickup_zip', v_existing.pickup_zip,
        'pickup_contact_name', v_existing.pickup_contact_name, 'pickup_contact_phone', v_existing.pickup_contact_phone,
        'delivery_address', v_existing.delivery_address, 'delivery_unit', v_existing.delivery_unit,
        'delivery_city', v_existing.delivery_city, 'delivery_state', v_existing.delivery_state, 'delivery_zip', v_existing.delivery_zip,
        'delivery_contact_name', v_existing.delivery_contact_name, 'delivery_contact_phone', v_existing.delivery_contact_phone,
        'vehicle_available_date', v_existing.vehicle_available_date, 'special_instructions', v_existing.special_instructions
      ), 'updated', jsonb_build_object(
        'pickup_address', p_pickup_address, 'pickup_unit', p_pickup_unit,
        'pickup_city', p_pickup_city, 'pickup_state', p_pickup_state, 'pickup_zip', p_pickup_zip,
        'pickup_contact_name', p_pickup_contact_name, 'pickup_contact_phone', p_pickup_contact_phone,
        'delivery_address', p_delivery_address, 'delivery_unit', p_delivery_unit,
        'delivery_city', p_delivery_city, 'delivery_state', p_delivery_state, 'delivery_zip', p_delivery_zip,
        'delivery_contact_name', p_delivery_contact_name, 'delivery_contact_phone', p_delivery_contact_phone,
        'vehicle_available_date', p_vehicle_available_date, 'special_instructions', p_special_instructions
      ))
    );
  end if;

  return query select
    v_new_status, (not v_match), v_existing.status,
    (v_existing.status <> 'review_required' and v_new_status = 'review_required'),
    false,
    v_pending_confirmation,
    v_new_revision;
end;
$$;

revoke execute on function public.upsert_booking_details(
  text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, date, text, text, timestamptz, text, uuid
) from public;
revoke execute on function public.upsert_booking_details(
  text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, date, text, text, timestamptz, text, uuid
) from anon;
revoke execute on function public.upsert_booking_details(
  text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, date, text, text, timestamptz, text, uuid
) from authenticated;
grant execute on function public.upsert_booking_details(
  text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, date, text, text, timestamptz, text, uuid
) to service_role;

commit;
