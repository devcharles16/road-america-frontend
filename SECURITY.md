# Data access and security rules

Internal engineering reference. Background: on 2026-12-16 the public Supabase key could read all quotes and shipments. That was contained the same day, and `security_lockdown_2026_12_16.sql` records the containment plus the hardening.

## Access model
- **The browser talks to the backend, not to the database,** for anything containing customer or operational data. The backend (`server/`) uses the service-role key, which is never shipped to the browser, and checks the caller's role and ownership.
- **The browser may use the database directly only for:**
  - `blog_posts`: published posts, read only;
  - `banners`: read only; staff edits go through `PUT /api/admin/banner`;
  - `profiles`: the signed-in user's own row. A database trigger blocks anyone but staff tools from setting or changing a role.

  This list is enforced by `tests/security/browserDataAccess.test.mjs`. Adding a table to it needs a security review.
- **Server-only tables** (no access for `anon`, `authenticated` or `PUBLIC`): `quotes`, `shipments`, `payment_authorizations`, `booking_selections`, `booking_details`, `booking_cancellations`, `booking_audit_log`, `customer_notification_preferences`, `business_inquiries`.
- **Backend-only database functions** (EXECUTE for `service_role` only): `convert_quote_to_shipment`, `apply_website_tracking_status`, `begin_capture_unless_canceled`, `confirm_booking_revision`, `record_cancellation_request`, `resolve_material_change_review`, `update_shipment_status`, `upsert_booking_details`.

## Backend authorization rules
- **Staff endpoints** use `requireAuth` with `requireOneOf(["admin","employee"])`, or `requireRole("admin")` where only admins may act.
- **Customer endpoints** use `requireAuth` with `requireClient`, and filter by the signed-in account: user id, or an exact case-insensitive email match.
- **Public endpoints** (quote submission, tracking, booking by link) must:
  - require the secret the customer was given (a booking token, or reference plus exact email);
  - return only what the page shows.
- **Email matching:** never match emails with a raw `ilike`. Escape `%`, `_` and `\` first, using `escapeIlikeWildcards`.
- **No hand-built filters:** never build PostgREST `.or()` or filter strings from user input.
- **Webhooks** (HubSpot through Zapier, Stripe) must verify their shared secret or signature.

## New tables and functions (required checklist)
New objects created by `postgres` in `public` get **no** automatic access for `anon` or `authenticated`; this is set by the default privileges in the lockdown migration. For every new table:
1. Enable RLS.
2. Decide: server-only (the default), or deliberately public or per-user. Public or per-user access needs written approval, an explicit `GRANT`, an RLS policy limited to exactly the rows needed, and an entry in the browser allow-list test.
3. Add it to `SERVER_ONLY_TABLES` in `scripts/security/check-public-exposure.mjs` if it holds customer or operational data.
4. Commit the SQL to the repo. Don't change access rules only in the dashboard.

For new functions, revoke EXECUTE from `PUBLIC`, `anon` and `authenticated` unless the browser genuinely needs to call it.

## Automated checks
- **CI** (`.github/workflows/ci.yml`, every PR and every push to main):
  - `npm run test:security`: browser data-access guard, the migration tested in real Postgres with each role, and the monitor's logic;
  - backend scenario tests, including `test-scenarios/securityAccess.test.js` (role, ownership and exact-match checks);
  - all existing frontend and backend suites.
- **Hourly monitor** (`.github/workflows/security-exposure-monitor.yml`): a read-only, count-only check that no server-only table is visible to the public key. It needs repository variables `SUPABASE_URL` and `SUPABASE_ANON_KEY` (both public values). A failure notifies repository admins.

## Recommended monitoring (outside this repo)
- **Logs:** Supabase log drains or alerts for `/rest/v1/*` requests with the `anon` role to any server-only table, and for spikes in 401 or 403 responses.
- **Advisors:** Supabase Security Advisor, run after every schema change and reviewed weekly.
- **Audit log:** watch the organization audit log for changes to RLS, policies, grants and API keys.
- **Render:** an alert on 5xx rates. Watch the volume of `/api/track` and `/api/notifications/new-quote` requests for enumeration attempts, and consider rate limiting.
- **Key rotation:** rotate the service-role key if it may have been exposed, and after any staff departure with access.
