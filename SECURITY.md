# Data access and security rules

Internal engineering reference. Background: on 2026-12-16 the public Supabase key could read all quotes and shipments. That was contained the same day directly in the database. The version-controlled migration that records the containment and adds further hardening is in a separate database PR, so it can be reviewed and run independently of application deployments.

## Access model
- **The browser talks to the backend, not to the database,** for anything containing customer or operational data. The backend (`server/`) uses the service-role key, which is never shipped to the browser, and checks the caller's role and ownership.
- **The browser may use the database directly only for:**
  - `blog_posts`: published posts, read only;
  - `banners`: read only; staff edits go through `PUT /api/admin/banner`;
  - `profiles`: the signed-in user's own row. The database hardening migration adds a trigger that blocks anyone but staff tools from setting or changing a role.

  This list is enforced by `tests/security/browserDataAccess.test.mjs`. Adding a table to it needs a security review.
- **Server-only tables** (no access for `anon`, `authenticated` or `PUBLIC`): `quotes`, `shipments`, `payment_authorizations`, `booking_selections`, `booking_details`, `booking_cancellations`, `booking_audit_log`, `customer_notification_preferences`, `business_inquiries`.
- **Backend-only database functions** (EXECUTE for `service_role` only): `convert_quote_to_shipment`, `apply_website_tracking_status`, `begin_capture_unless_canceled`, `confirm_booking_revision`, `record_cancellation_request`, `resolve_material_change_review`, `update_shipment_status`, `upsert_booking_details`.

## Backend authorization rules
- **Staff endpoints** use `requireAuth` with `requireOneOf(["admin","employee"])`, or `requireRole("admin")` where only admins may act.
- **Customer endpoints** use `requireAuth` with `requireClient`. They return:
  - shipments linked to the account's user id;
  - plus shipments **not linked to any account** whose customer email exactly matches the account email, but **only if that email is verified**.

  "Verified" comes from the auth server's own records (see `hasVerifiedEmail`): a confirmation email was actually sent and then confirmed, or an external sign-in provider vouches for the same address. Accounts auto-confirmed while "Confirm email" was off had no confirmation email sent, so they don't count. There are no time estimates or date cutoffs. Email matching never moves or returns a shipment linked to another account, and nothing links a shipment to an account automatically by email. Staff can link an unlinked shipment to an account after confirming the customer's identity (`POST /api/admin/shipments/:id/link-account`).
- **Public endpoints** (quote submission, tracking, booking by link) must:
  - require the secret the customer was given (a booking token, or reference plus exact email);
  - return only what the page shows.
- **Email matching:** never match emails with a raw `ilike`. Escape `%`, `_` and `\` first, using `escapeIlikeWildcards`.
- **No hand-built filters:** never build PostgREST `.or()` or filter strings from user input.
- **Webhooks** (HubSpot through Zapier, Stripe) must verify their shared secret or signature. Integration secrets are per webhook, compared in constant time, and rotated with a time-limited overlap (`server/utils/webhookSecrets.js`, procedure in `WEBHOOK_SECRET_ROTATION.md`).
- **Client identity for rate limits** (`server/utils/clientIp.js`) uses trusted information only:
  - direct API calls: `req.ip`, derived with `TRUST_PROXY_HOPS` (default 1), which must match the real number of proxies in front of the backend. Measure it with the admin-only page `/admin/request-diagnostics` (backend endpoints `/api/admin/request-diagnostics` and `/book/api/admin/request-diagnostics`, administrators only, salted fingerprints only, and switched off unless `REQUEST_DIAGNOSTICS_ENABLED=true`). Turn it off again after measuring;
  - booking requests through Netlify: Netlify's visitor-address header is trusted only with a valid Netlify proxy signature (`X-NF-Sign`, secret `NETLIFY_PROXY_SIGNING_SECRET` on both Netlify and Render; the rule is in `netlify.toml`).
- **Rate limits** (`server/middleware/rateLimit.js`, in-memory, per instance):
  - tracking: 30 per 10 minutes per client;
  - booking lookups by reference and email: 20;
  - booking-link calls: 120;
  - quote notifications: 10.

  `RATE_LIMIT_DISABLED=true` turns them all off without a redeploy.
- **Quote notifications** are built only from the saved quote and sent only to its stored email. Each one (staff alert, customer confirmation) is recorded in `quote_notifications`, so it's sent at most once and only failures are retried.
  - Until the table exists, an in-memory record is used. The table is re-checked every minute, so no restart is needed after the migration.
  - If a delivery can't be recorded, it stays "sending" and is never re-sent automatically. Staff can re-send with `POST /api/notifications/retry/:referenceId?includeStuck=true` after checking the email provider's log.
  - Every send carries a stable idempotency key, so Resend refuses a true duplicate within 24 hours.

## New tables and functions (required checklist)
New objects created by `postgres` in `public` get **no** automatic access for `anon` or `authenticated`; this is set by the default privileges in the lockdown migration. For every new table:
1. Enable RLS.
2. Decide: server-only (the default), or deliberately public or per-user. Public or per-user access needs written approval, an explicit `GRANT`, an RLS policy limited to exactly the rows needed, and an entry in the browser allow-list test.
3. Add it to `LOCKED` (privileges revoked) or `ROW_PROTECTED` in `scripts/security/check-public-exposure.mjs` if it holds customer or operational data.
4. Commit the SQL to the repo. Don't change access rules only in the dashboard.

For new functions, revoke EXECUTE from `PUBLIC`, `anon` and `authenticated` unless the browser genuinely needs to call it.

## Automated checks
- **CI** (`.github/workflows/ci.yml`, every PR and every push to main):
  - `npm run test:security`: browser data-access guard and the monitor's logic (the database PR adds the migration tested in real Postgres with each role);
  - backend scenario tests, including `test-scenarios/securityAccess.test.js` (role, ownership and exact-match checks);
  - all existing frontend and backend suites.
- **Hourly monitor** (`.github/workflows/scheduled-checks.yml`): a read-only, count-only check with the public anon key (never a service-role key).
  - **Locked tables** must answer "permission denied", so a granted privilege is caught even when the table is empty.
  - Since the Stage B migration (2026-12-16), all 10 operational tables are locked.
  - **Confidential:** this repository and its Actions logs are public, so the check prints only a generic PASS/FAIL line. Details go **privately by email** to the owners (secrets `SECURITY_ALERT_RESEND_API_KEY`, `SECURITY_ALERT_TO`, `SECURITY_ALERT_FROM`). A weekly "running normally" email confirms it's alive.
  - **No public alerts:** never post security findings in public issues, pull requests or logs.

- **Backend hourly monitor** (`server/security/securityMonitor.js`): the backend runs the same read-only check (`server/security/exposureCheck.js`) about one minute after startup and then every hour.
  - It uses the existing Resend setup to email the owners privately, and costs nothing extra.
  - Emails go only on a new or changed problem, as a reminder every 24 hours while a problem continues, and once when it's resolved.
  - Logs show only PASS/FAIL.
  - It refuses any key other than the public anon key.
  - Settings on Render: `SUPABASE_ANON_KEY` (public value) and `SECURITY_ALERT_TO`. `SECURITY_MONITOR_DISABLED=true` switches it off.
  - The GitHub "Scheduled checks" workflow stays as an independent backup.

## Pending operational verification
- **Notification table use** is confirmed only after the next genuine customer quote, not a test submission. Then run, read-only: `select kind, status, count(*) from public.quote_notifications group by 1, 2;`. Expected: `admin / sent` and `customer / sent`.

## Recommended monitoring (outside this repo)
- **Logs:** Supabase log drains or alerts for `/rest/v1/*` requests with the `anon` role to any server-only table, and for spikes in 401 or 403 responses.
- **Advisors:** Supabase Security Advisor, run after every schema change and reviewed weekly.
- **Audit log:** watch the organization audit log for changes to RLS, policies, grants and API keys.
- **Render:** an alert on 5xx rates. Watch the volume of `/api/track` and `/api/notifications/new-quote` requests for enumeration attempts, and consider rate limiting.
- **Key rotation:** rotate the service-role key if it may have been exposed, and after any staff departure with access. Rotate integration webhook secrets the same way, following `WEBHOOK_SECRET_ROTATION.md`.
