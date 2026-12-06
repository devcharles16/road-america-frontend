# Booking cancellation: setup, contract and limitations

Staff action (the only one): set the HubSpot ticket's **Cancellation Request** to **Cancel**.
A Zap (not built yet; keep it OFF) posts to
`POST /api/integrations/hubspot-cancellation-request`. The server then releases any uncaptured
card hold, blocks capture and new checkouts, checks Central Dispatch posting and carrier state,
and moves the ticket to Customer Canceled only when everything is settled.

## Deployment order and rollback

1. Run `booking_cancellations_setup.sql` in Supabase **first**.
2. Then deploy the server code. The capture endpoint calls `begin_capture_unless_canceled()`
   on every capture, so code deployed before the migration makes captures fail with
   `server_error`. Nothing is charged, but captures stop working.
3. **Normal rollback:** redeploy the previous server code. No database change is needed. The
   migration is additive and the previous code works unchanged on the migrated schema.
4. `booking_cancellations_cleanup_optional.sql` is optional. Run it only after the previous code
   is live. It refuses to run unless the same session first runs
   `set ra.previous_code_deployed = 'confirmed';`. It also refuses while any payment row is
   mid-cancellation.

## Server configuration (Render environment variables)

Every missing or unknown value fails closed. The cancellation is still recorded, capture is
blocked and an uncaptured hold is still released, but the ticket is never moved automatically.

| Variable | Required for | Value |
|---|---|---|
| `HUBSPOT_CANCELLATION_WEBHOOK_SECRET` | the endpoint at all | new secret, separate from capture |
| `HUBSPOT_CANCELLATION_REQUEST_PROPERTY` | the endpoint at all | internal name of "Cancellation Request" |
| `HUBSPOT_CANCELLATION_CANCEL_LABEL` | optional | option label, default `Cancel`; its internal value is looked up from HubSpot |
| `HUBSPOT_CD_LISTING_ID_PROPERTY` | automatic completion | internal name of the Listing ID property |
| `HUBSPOT_CD_POSTING_STATUS_PROPERTY` | automatic completion | internal name of the posting status property |
| `HUBSPOT_CD_POSTING_NEVER_POSTED_VALUES` | automatic completion | internal value of **Not Posted** only |
| `HUBSPOT_CUSTOMER_CANCELED_STAGE_ID` | automatic stage move | internal id of the Customer Canceled stage |
| `HUBSPOT_PRE_ASSIGNMENT_STAGE_IDS` + `HUBSPOT_CARRIER_ASSIGNED_STAGE_IDS` | carrier source A | comma-separated stage ids: stages before any carrier assignment, and Assigned/Dispatched plus every later stage |
| `HUBSPOT_CARRIER_ASSIGNMENT_FIELDS` | carrier source B | JSON list of verified fields (see below) |

**Carrier state.** At least one source (A or B) must be configured. Stage configuration alone is
sufficient; no carrier property is required. Both stage lists are needed so that every stage can
be classified. A stage in neither list, including Customer Canceled itself, counts as unknown.
Website Tracking Status (Carrier Assigned or later) is always checked as well, but it is only
ever used as evidence that a carrier is assigned.

Each field in `HUBSPOT_CARRIER_ASSIGNMENT_FIELDS` is interpreted by its type:
- **boolean:** `true` means assigned and `false` means not assigned;
- **enumeration:** listed `assigned` / `notAssigned` internal values (both lists are required);
- **text:** any non-blank value means assigned.

A blank value counts as unknown unless the field's entry sets `"blank":"not_assigned"`. Any
other value is unknown. A malformed setting rejects the whole setting, so carrier state becomes
unknown.

```json
[{"property":"<bool>","type":"boolean","blank":"not_assigned"},
 {"property":"<dropdown>","type":"enumeration","assigned":["<assigned value>"],"notAssigned":["<not assigned value>"]}]
```

The outcome is decided as follows:
- **Any source says assigned**, including when sources conflict: carrier cancellation required.
- **Any configured source is unknown**, or no source is configured: unknown.
- **Neither:** not assigned.

Only "not assigned" allows completion.

**Posting state.** The ticket can complete only with **no Listing ID** and a posting status equal
to the configured **Not Posted** value. These never qualify:
- blank;
- Posting;
- Posted without a Listing ID;
- Failed;
- any unknown value.

All of these remain unresolved, because a listing may exist without a saved ID. A recorded
Listing ID always means the listing must be removed. The Listing ID is never changed.

**HubSpot properties to create** (written by the server; all other names come from configuration):
- **Cancellation Status** (`cancellation_status`), dropdown:
  - In Progress / `in_progress`;
  - Action Required / `action_required`;
  - Completed / `completed`.
- **Cancellation Result** (`cancellation_result`), multi-line text.

## Request and response contract

Request headers: `Content-Type: application/json` and `X-Webhook-Secret`.
Body: `{"quote_number":"RA-…","ticket_id":"<HubSpot ticket id>"}`. `ticket_id` is optional; if
omitted, the ticket is found by Quote Number and must be unique.

The response always includes `result`, `nextAction` and a staff-readable `message`. Processed
requests also include `paymentResult`, `listingResult`, `carrierResult`, `holdReleased`,
`refundReviewRequired` and `ticketMovedToCustomerCanceled`.

| HTTP | `result` | `nextAction` | Future Zap should |
|---|---|---|---|
| 200 | `cancellation_completed` | `none` | stop |
| 200 | `retry_later` (payment still settling is the only blocker) | `retry_later` | wait (e.g. 10 min) and repeat the same request, **at most 3 times**; then create a staff task with `message` |
| 200 | `action_required` | `staff_task` | create a HubSpot task for the ticket owner with `message` |
| 200 | `ticket_reference_mismatch`, `ticket_not_found`, `reference_not_found` | `staff_task` | create a task: the data or the Zap mapping needs correcting; do not retry |
| 200 | `cancellation_not_requested` | `none` or `staff_task` | `none`: stop. `staff_task`: create a task (Cancel was withdrawn after a cancellation was already recorded) |
| 400 | `invalid_request` | none | stop; fix the Zap mapping (developer) |
| 401 | none | none | stop; fix the secret (developer) |
| 502 | `hubspot_unavailable`, `hubspot_sync_failed` | `retry_later` | replay the same request, at most 3 times, spaced out; then notify the developer |
| 500 | `server_error` | none | replay once; then notify the developer |
| 500 | `not_configured` | `retry_later` | do not replay; fix the server configuration (developer) |

Replaying a request never repeats a payment action, because final payment results are stored.
Do **not** enable Zapier's blanket Autoreplay: it cannot tell these cases apart. The bounded
retries above belong in the future Zap; no retry system is built into the server.

## Limitations (not solved by this change)

- **Posting race.** "Not Posted" does not protect against a posting request that was already
  running when Cancel was set. The posting Zap/workflow filter on Cancellation Request = Not
  Requested only stops postings that start afterwards.
- **The final read is not a lock.** The ticket is re-read just before it is moved to Customer
  Canceled, and the request, posting/listing, carrier and stage are re-checked. This narrows the
  window, but a HubSpot or Zapier change made after that read is not prevented.
- **Central Dispatch is not automated.** There is no listing removal or carrier cancellation;
  these remain staff work in Central Dispatch until automatic removal is built and verified.
  Sandbox listings exist from earlier manual posting tests (for example 313972068 and
  314046307); this code never calls Central Dispatch and does not touch them.
- **Testing so far.** Verified only with simulated Stripe, HubSpot and database, and the SQL
  against an in-memory Postgres 17. Nothing has run against the real Stripe, HubSpot or Supabase
  APIs, and the advisory lock has not been exercised across two real database connections.
- **No undo.** Once recorded, a cancellation keeps blocking capture and new checkouts even if
  Cancel is withdrawn in HubSpot.
