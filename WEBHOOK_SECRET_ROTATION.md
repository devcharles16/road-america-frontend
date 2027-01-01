# Rotating integration webhook secrets

The integration endpoints under `/api/integrations/*` are called by automation
workflows (HubSpot through Zapier). Each endpoint checks the `X-Webhook-Secret`
header against **its own** secret:

| Endpoint | Secret variable |
|---|---|
| `POST /api/integrations/hubspot-pricing` | `HUBSPOT_SYNC_WEBHOOK_SECRET` |
| `POST /api/integrations/hubspot-capture-request` | `HUBSPOT_CAPTURE_WEBHOOK_SECRET` |
| `POST /api/integrations/hubspot-tracking-status` | `HUBSPOT_TRACKING_WEBHOOK_SECRET` |
| `POST /api/integrations/hubspot-cancellation-request` | `HUBSPOT_CANCELLATION_WEBHOOK_SECRET` |

The check is in `server/utils/webhookSecrets.js`. Comparison is constant-time
(`crypto.timingSafeEqual` over SHA-256 digests). Values are never logged or
returned; log lines name the variable only.

## How the overlap works

For any one webhook, `<NAME>` is the current secret. To retire a secret without
downtime, the old value can be accepted **temporarily** alongside it:

| Variable | Meaning |
|---|---|
| `<NAME>_PREVIOUS` | The secret being retired |
| `<NAME>_PREVIOUS_STARTED_AT` | Required fixed start time with timezone, e.g. `2027-01-05T18:00:00Z`. |
| `<NAME>_PREVIOUS_EXPIRES_AT` | **Required** with `_PREVIOUS`. ISO 8601 time **with a timezone**, e.g. `2027-01-06T18:00:00Z`. At most **7 days** after the fixed start. |

The previous secret is accepted only when:
- all three rotation variables are set;
- both timestamps include a timezone and the current time is within the window (start inclusive, expiry exclusive);
- the configured duration is positive and at most seven days. An oversized window stays invalid across time changes and restarts;
- the value is not used by any other webhook (current or previous).

If any condition fails, the previous secret is simply not accepted. The current
secret is unaffected. The reason appears once in the logs, for example
`[webhook-auth] HUBSPOT_SYNC_WEBHOOK_SECRET_PREVIOUS is not accepted (missing_expiry).`

Before deploying, verify privately that the four current secrets are distinct.
Two senders for the same endpoint may share its credential. If different endpoints
share a current value, every affected endpoint rejects that value with 401.
Distinct current values and valid independent previous credentials still work.
Resolve any duplicates before rollout. Never paste values in logs or tickets.

Use real calendar dates and hours 00 through 23. Invalid dates disable the
retiring credential even if the runtime could normalize them into another month.

Log lines to watch during a rotation:
- `[webhook-auth] <NAME>: accepted the previous credential; overlap ends …`: a sender still uses the old secret.
- `[webhook-auth] <NAME>: rejected (expired previous credential).`: a sender still uses the old secret after the overlap ended.
- `[webhook-auth] <NAME>: rejected (incorrect credential | missing credential | malformed credential).`
- `[webhook-auth] <NAME> has the same value as <OTHER>.`: the shared current value is blocked. Assign unique replacements to the affected endpoints.

## Planned rotation (one webhook at a time)

1. **Generate** a new random secret (at least 32 characters) in a password
   manager. Never reuse a value from another webhook or an earlier rotation.
2. **Backend settings, one save:**
   - `<NAME>_PREVIOUS` = the value currently in `<NAME>` (copy it within the settings screen);
   - `<NAME>_PREVIOUS_STARTED_AT` = the current UTC timestamp. Keep it fixed throughout the rotation, including redeployments.
   - `<NAME>_PREVIOUS_EXPIRES_AT` = a time a few hours to a few days ahead (UTC);
   - `<NAME>` = the new secret.

   Confirm the settings are live on all instances before changing senders.
   Senders using the old value keep working through the overlap.
3. **Update every sender** of this webhook to the new secret. Some webhooks have
   more than one sending workflow; update them all.
4. **Validate** with test records only. Confirm there are no
   `accepted the previous credential` lines for this webhook after the senders
   were updated.
5. **End the overlap:** delete `<NAME>_PREVIOUS`, `<NAME>_PREVIOUS_STARTED_AT` and
   `<NAME>_PREVIOUS_EXPIRES_AT`. If this step is forgotten, the old value still
   stops working at the expiry time.
6. **Revoke** the old value wherever else it is stored, and record the rotation
   date.

**Rollback** during the overlap: point the senders back to the old value, which
is still accepted until the expiry. To abandon the rotation, set `<NAME>` back to
the old value and delete all three `_PREVIOUS` variables.

## Emergency: an old or current secret is compromised

- **Old secret, during an overlap:** delete `<NAME>_PREVIOUS`, or set
  `<NAME>_PREVIOUS_EXPIRES_AT` to a past time. It is rejected as soon as the
  backend loads the change on each instance. Senders
  still on the old value fail with 401 until updated.
- **Current secret:** set `<NAME>` to a new value **without** a `_PREVIOUS`
  overlap, then update the senders. Requests with the compromised value are
  rejected once all instances load the new settings. Expect 401s from senders until they are updated: the
  workflows that call these endpoints must be re-run or retried afterwards.
- In both cases, review recent requests to that endpoint and the records it changes.

## Guarantees covered by tests

`server/utils/__tests__/webhookSecrets.test.js` (unit) and
`server/test-scenarios/webhookSecretRotation.test.js` (the real router) cover:
- normal operation;
- missing, empty, malformed and incorrect secrets;
- overlap acceptance, expiry and the 7-day limit;
- revocation on the next request;
- rejection of any secret belonging to another webhook;
- no secret value in logs or responses.
