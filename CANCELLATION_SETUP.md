# Booking cancellation: setup, contract and limitations

Staff action (the only one): set the HubSpot ticket's **Cancellation Request** to **Cancel**.
A Zap (not built yet; keep it OFF) posts to
`POST /api/integrations/hubspot-cancellation-request`. The server then releases any uncaptured
card hold, blocks capture and new checkouts, and checks Central Dispatch posting and carrier
state. It sets **Cancellation Status = completed** only after every required step succeeds and a
final re-read of the ticket confirms it.

**The server never moves the ticket.** A HubSpot workflow (to be built, OFF until approved)
moves it to Customer Canceled when Cancellation Status becomes `completed`.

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

## Release steps (each one needs approval; nothing here has been run)

1. **Secret.** Put the same `HUBSPOT_CANCELLATION_WEBHOOK_SECRET` value in Render (Environment,
   save **without** deploying) and in the Zap's POST action header `X-Webhook-Secret`. The value
   lives only in a local file outside the repo and is copied with the clipboard, never pasted
   into chat or committed.
2. **Migration.** Run `booking_cancellations_setup.sql` in the Supabase SQL editor. It is
   additive, and the code currently deployed is unaffected by it.
3. **End-to-end test (Stripe TEST mode).** Run it against the migrated database before
   deploying, as described below.
4. **Merge the PR.** Render auto-deploys `main`.
5. **After deploy:** `GET /` is healthy. A capture request for a non-existent RA number returns
   the same result as before. Use the Zap's "Test step" only with the test ticket.
6. **Turn on** the HubSpot workflow "Road America – Complete Cancellation", then publish the
   cancellation Zap. Do **not** enable Zapier Autoreplay.

Rollback: redeploy the previous commit. Leave the migration in place.

## End-to-end test (Stripe TEST mode, local branch server)

This test runs the branch server on `localhost:4000` with a Stripe **test** key. Supabase and
HubSpot are the real ones, so it uses only one dedicated test quote: an RA number, plus a
matching Lead Intake ticket with an internal email address, at a stage before carrier
assignment, with Posting Status `Not Posted` and no Listing ID. No live payments are involved.
**Isolation.** The launcher refuses to start unless all of these hold:
- the key is a test key;
- the key's Stripe environment has **no enabled webhook endpoint off this machine**. Its events
  then reach only the local Stripe CLI listener and are never sent to production. (A dedicated
  Stripe sandbox with no endpoints is recommended.)
- the migration is applied.

Production would refuse a test event even if one reached it, for two reasons: the signature is
checked against the live signing secret, and the `livemode` check rejects test events. A test
key cannot read or change live payments.

Steps:
1. Run `node prepare-test-quote.mjs --email <internal mailbox>`. The default is a dry run; add
   `--apply` to write. It creates:
   - a TEST ONLY quote, approved at $1.00;
   - its Lead Intake ticket: either the one the quote Zap creates, or one the script creates with
     no contact;
   - on that ticket, Posting Status = Not Posted.

   It doesn't use the public form, so no reCAPTCHA check, Meta/Google events or server emails.
2. Run `start-e2e-server.ps1`. It asks for the test key without echoing it, runs the checks above,
   and starts the server and the Stripe CLI listener.
3. Load the helpers with `. .\e2e-requests.ps1`, then run `New-TestBookingLink RA-#####`. Open the
   link, book, and pay with the test card `4242 4242 4242 4242`. Expected:
   - the `payment_authorizations` row is `authorized`;
   - the ticket's Card Hold Status is `Authorized`.
4. On the test ticket, set Cancellation Request = Cancel. Then run
   `Send-Cancellation RA-##### <ticketId>`. Check with `Get-TestState`. Expected:
   - 200, `cancellation_completed`, `paymentResult: hold_released`;
   - the Stripe test PaymentIntent is `canceled`;
   - the row is `canceled`;
   - a `booking_cancellations` row exists;
   - on the ticket, Cancellation Status is `completed`, Card Hold Status is `Not Authorized`,
     and the stage is unchanged (the workflow is OFF).
5. Run `Send-Cancellation` again. It returns the same result, and Stripe shows no new cancel
   call.
6. Run `Send-CaptureRequest RA-##### <ticketId>`. It returns 409 `cancellation_requested`, and
   nothing is captured. Opening the booking link again refuses a new checkout.

The positive capture path (the existing behavior) is covered by `paymentLifecycle.test.js`.

## Configuration

The HubSpot values were **verified read-only in the Road America portal on 2026-12-06** (ticket
property definitions and the ticket pipelines API). They are built in as defaults in
`server/utils/hubspotTickets.js` (`VERIFIED_CANCELLATION_DEFAULTS`). Each can be overridden by
the environment variable shown; setting a variable to an empty value disables it, which fails
closed.

The only value Render needs is the new secret, **`HUBSPOT_CANCELLATION_WEBHOOK_SECRET`**
(separate from the capture secret).

| Setting | Verified default | Override |
|---|---|---|
| Cancellation Request property | `cancellation_request` (options `Not Requested`, `Cancel`) | `HUBSPOT_CANCELLATION_REQUEST_PROPERTY` |
| Cancel option label | `Cancel`; its internal value is looked up from HubSpot | `HUBSPOT_CANCELLATION_CANCEL_LABEL` |
| Listing ID property | `central_dispatch_listing_id` (single-line text) | `HUBSPOT_CD_LISTING_ID_PROPERTY` |
| Posting status property | `central_dispatch_posting_status` (options `Not Posted`, `Posting`, `Posted`, `Failed`) | `HUBSPOT_CD_POSTING_STATUS_PROPERTY` |
| Never-posted value | `Not Posted` only | `HUBSPOT_CD_POSTING_NEVER_POSTED_VALUES` |
| Pre-assignment stages | see the mapping below | `HUBSPOT_PRE_ASSIGNMENT_STAGE_IDS` |
| Assigned-or-later stages | see the mapping below | `HUBSPOT_CARRIER_ASSIGNED_STAGE_IDS` |
| Carrier assignment fields | none (stage is the verified source) | `HUBSPOT_CARRIER_ASSIGNMENT_FIELDS` |

Result properties written by the server (they exist, with these internal values):
- `cancellation_status`: `in_progress` / `action_required` / `completed`;
- `cancellation_result`: multi-line text;
- `customer_card_hold_status`: set to `Not Authorized` when the hold is gone.

**"Road America - Lead Intake" pipeline (`772900939`), stage mapping used for carrier detection:**

| Stage | ID | Treated as |
|---|---|---|
| New Request | 1129719714 | before assignment |
| Quote Sent | 1130078584 | before assignment |
| Ready to Book | 1130078586 | before assignment |
| Future Booking | 1331037006 | before assignment |
| Invoice Sent | 1130078587 | before assignment |
| Invoice Paid | 1130078588 | before assignment |
| Posted to load board | 1232239133 | before assignment (listing and posting checks still apply) |
| Assigned / Dispatched | 1130078589 | **carrier assigned** |
| Picked Up | 1232265531 | **carrier assigned** |
| Delivered | 1130078590 | **carrier assigned** |
| Follow-Up | 1130078585 | unknown (can't be completed automatically) |
| No Response/Dead Lead | 1152634548 | unknown |
| Customer Canceled | 1264213000 | unknown (already-completed requests are recognized from stored state) |
| Ticket Closed | 1129719715 | unknown |

Tickets in other pipelines (TOLM Lead for RA, RA - Freight & Logistics, Caribbean Motoring -
Tracker, Support Pipeline) match neither list, so their carrier state is unknown and they never
complete automatically.

**Carrier state.** Stage configuration alone is sufficient; no carrier property is required.
Website Tracking Status (Carrier Assigned or later) is always checked as well, but it is only
ever used as evidence that a carrier is assigned. If verified carrier fields are added later
(source B), each is interpreted by its type:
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

**HubSpot workflow (to be built, OFF until approved).** Trigger: Cancellation Status is
`completed`. Action: set the ticket stage to Customer Canceled (`1264213000`). The server sets
`completed` only when all of these hold:
- the payment is settled (hold released, already released, expired, checkout closed, or no
  payment);
- no Listing ID is recorded and the posting status is Not Posted;
- the carrier state is "not assigned";
- the final re-read confirms all of the above, and the ticket's Cancellation Request, Quote
  Number and stage are unchanged.

## Request and response contract

Request headers: `Content-Type: application/json` and `X-Webhook-Secret`.
Body: `{"quote_number":"RA-…","ticket_id":"<HubSpot ticket id>"}`. `ticket_id` is optional; if
omitted, the ticket is found by Quote Number and must be unique.

The response always includes `result`, `nextAction` and a staff-readable `message`. Processed
requests also include `paymentResult`, `listingResult`, `carrierResult`, `holdReleased`,
`refundReviewRequired` and `cancellationStatus`.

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
- **The final read is not a lock.** The ticket is re-read just before Cancellation Status is set to
  `completed`, and the request, posting/listing, carrier and stage are re-checked. This narrows the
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
