-- READ-ONLY security review queries (counts and dates only; no customer
-- details are returned). Run in the Supabase SQL editor.
--
-- "Auto-confirmed" = an account whose email_confirmed_at is within 10
-- seconds of created_at. Supabase sets it that way when "Confirm email" is
-- OFF, so those emails were never actually verified. The backend treats such
-- accounts as unverified for email-based shipment matching (see
-- hasVerifiedEmail in server/routes/shipmentsRouter.js).

-- R1. Accounts by verification state.
select
  count(*) as total_accounts,
  count(*) filter (where email_confirmed_at is null) as unconfirmed,
  count(*) filter (where email_confirmed_at is not null
                   and email_confirmed_at - created_at <= interval '10 seconds') as auto_confirmed_legacy,
  count(*) filter (where email_confirmed_at - created_at > interval '10 seconds') as genuinely_confirmed
from auth.users;

-- R2. When genuine confirmations start. Use the earliest date as a guide for
--     the EMAIL_VERIFICATION_ENFORCED_SINCE backend setting (optional).
select
  min(created_at) filter (where email_confirmed_at - created_at > interval '10 seconds') as first_genuinely_confirmed_signup,
  max(created_at) filter (where email_confirmed_at is not null
                          and email_confirmed_at - created_at <= interval '10 seconds') as last_auto_confirmed_signup
from auth.users;

-- R3. Legacy auto-confirmed accounts that already have shipments LINKED to
--     them (unaffected: linked shipments are still shown). Review if any.
select count(distinct s.user_id) as legacy_accounts_with_linked_shipments,
       count(*) as linked_shipments
from public.shipments s
join auth.users u on u.id = s.user_id
where u.email_confirmed_at is not null
  and u.email_confirmed_at - u.created_at <= interval '10 seconds';

-- R4. Unlinked shipments whose email matches a legacy auto-confirmed or
--     unconfirmed account. After this release these customers no longer see
--     them in "My shipments" until staff link the shipment to the account
--     (after confirming the customer's identity) or the customer verifies.
select count(*) as unlinked_shipments_matching_unverified_accounts
from public.shipments s
join auth.users u on lower(u.email) = lower(s.customer_email)
where s.user_id is null
  and (u.email_confirmed_at is null or u.email_confirmed_at - u.created_at <= interval '10 seconds');

-- R5. Shipments linked to an account whose email differs from the shipment's
--     customer email (possible incorrect links; review case by case).
select count(*) as linked_with_different_email
from public.shipments s
join auth.users u on u.id = s.user_id
where s.customer_email is not null and lower(u.email) <> lower(s.customer_email);

-- R6. Profiles holding staff roles (confirm each is expected).
select role, count(*) from public.profiles where role in ('admin', 'employee') group by role;
