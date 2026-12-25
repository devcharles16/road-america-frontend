// Supabase access for payment_authorizations. Plain table, no custom
// Postgres functions — see payment_authorizations_setup.sql for why that's
// sufficient here (unlike booking_details). Every write is WHERE-guarded
// so duplicate or out-of-order Stripe webhook delivery is a safe no-op,
// never a wrong overwrite of an already-authorized row — see each
// function's comment for exactly how.
import supabase from '../supabaseClient.js';

// 'authorized' alone used to be the only active state. Now that capture
// exists, 'capturing' (in flight), 'captured' (done — must never be
// re-authorized), and 'capture_uncertain' (unresolved — must not be
// re-authorized while the real outcome is still unknown) are active too.
// Matches exactly what payment_authorizations_active_reference_idx
// enforces at the database layer — this is the application-level mirror
// of that same rule, not a separate decision.
// 'canceling' / 'cancel_uncertain' (booking_cancellations_setup.sql): a cancellation is
// releasing this hold, or could not confirm the release yet — also not re-authorizable.
// 'amount_mismatch' (RA-01 Phase 2B, payment_authorizations_amount_mismatch_index.sql): Stripe
// holds an authorization whose amount differs from what the booking now expects. The hold is live
// until it expires or is released, so the booking must not take another one. It is never
// capturable (capture claims only 'authorized').
const ACTIVE_AUTHORIZATION_STATUSES = ['authorized', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain', 'amount_mismatch'];

/**
 * The booking's active authorization row ({ id, status, stripe_payment_intent_id,
 * stripe_checkout_session_id, status_reason }), or null. If more than one matched (only possible
 * before the active-reference index covered every active status), one is returned rather than
 * failing; the caller treats any result as "blocked".
 */
export async function getActiveAuthorization(referenceId) {
  const { data, error } = await supabase
    .from('payment_authorizations')
    .select('id, status, stripe_payment_intent_id, stripe_checkout_session_id, status_reason')
    .eq('reference_id', referenceId)
    .in('status', ACTIVE_AUTHORIZATION_STATUSES)
    .order('id', { ascending: false });
  if (error) throw error;
  const rows = data || [];
  return rows.find((r) => r.status === 'amount_mismatch') || rows[0] || null;
}

export async function hasActiveAuthorization(referenceId) {
  return !!(await getActiveAuthorization(referenceId));
}

/**
 * A payment attempt inside an open Checkout Session failed (e.g. a card decline). Stripe returns
 * the PaymentIntent to requires_payment_method "so that the payment can be retried", and the
 * session stays open and payable, so the row stays 'pending' and keeps tracking it. Only a note
 * of the latest failure is kept (Stripe's customer-facing message, e.g. "Your card was declined.";
 * no card data). Guarded by status = 'pending', so a delayed or duplicate failure event can never
 * touch a row that has since been authorized, captured, released or closed.
 */
export async function noteFailedPaymentAttempt(id, reason) {
  const { data, error } = await supabase
    .from('payment_authorizations')
    .update({ status_reason: reason || null, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return !!data;
}

/**
 * Id of this booking's most recent authorization attempt that is no longer
 * 'pending', or null if there is none. Checkout calls this only after
 * hasActiveAuthorization() returned false, so every such row has concluded
 * (expired, canceled, failed, ...). Used as the attempt identifier in the
 * checkout idempotency key (see buildCheckoutIdempotencyKey): it stays the
 * same for every retry of one attempt, and changes once that attempt ends.
 * 'pending' rows are excluded on purpose: the current attempt's own row is
 * pending, and counting it would give a same-attempt retry a new key.
 * Read-only; ids come from an identity column, so the latest is the highest.
 * (A booking has only a handful of rows, so they are filtered here.)
 */
export async function getLatestConcludedAttemptId(referenceId) {
  const { data, error } = await supabase
    .from('payment_authorizations')
    .select('id, status')
    .eq('reference_id', referenceId)
    .order('id', { ascending: false });
  if (error) throw error;
  const latest = (data || []).find((r) => r.status !== 'pending');
  return latest?.id ?? null;
}

export async function recordPendingAuthorization({
  referenceId, pkg, stripeCheckoutSessionId, stripePaymentIntentId, amountCents, currency, livemode,
}) {
  const { error } = await supabase.from('payment_authorizations').insert({
    reference_id: referenceId,
    package: pkg,
    stripe_checkout_session_id: stripeCheckoutSessionId,
    stripe_payment_intent_id: stripePaymentIntentId,
    amount_cents: amountCents,
    currency,
    livemode,
    status: 'pending',
  });
  if (error) throw error;
}

/**
 * Marks a session's row authorized. WHERE status = 'pending' is what makes
 * this safe against both duplicate delivery (a second checkout.session.
 * completed for the same session finds the row already 'authorized', not
 * 'pending', and no-ops) and out-of-order delivery (if a cancellation was
 * somehow processed first, the row is 'canceled'/'failed', not 'pending',
 * so this also no-ops rather than resurrecting it back to 'authorized').
 * A declined attempt earlier in the same session leaves the row 'pending'
 * (see noteFailedPaymentAttempt), so a successful retry is recorded here.
 *
 * stripePaymentIntentId must be the ID the caller already independently
 * verified via stripe.paymentIntents.retrieve() (see stripeWebhookRouter.js)
 * — persisted here so the row reflects the actual confirmed PaymentIntent,
 * not whatever (possibly absent) value was captured at session-creation
 * time.
 *
 * captureBefore (RA-01): Stripe's actual capture deadline as an ISO
 * timestamp, or null when Stripe did not provide a valid one. It is written
 * only together with the transition to authorized, so a duplicate
 * delivery (row already 'authorized') can never overwrite a recorded
 * deadline, and null is never written over anything (the column is simply
 * left out of the update). If the capture_before column does not exist yet
 * (backend deployed before payment_authorizations_capture_before.sql), the
 * authorization is still recorded, without the deadline.
 */
export async function markAuthorized(stripeCheckoutSessionId, { stripePaymentIntentId, authorizedAt, expiresAtEstimate, captureBefore = null }) {
  const fields = {
    status: 'authorized',
    stripe_payment_intent_id: stripePaymentIntentId,
    authorized_at: authorizedAt,
    expires_at_estimate: expiresAtEstimate,
    // Clears a note left by an earlier declined attempt in this same session.
    status_reason: null,
    updated_at: new Date().toISOString(),
  };
  const run = (update) => supabase
    .from('payment_authorizations')
    .update(update)
    .eq('stripe_checkout_session_id', stripeCheckoutSessionId)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();

  let { data, error } = await run(captureBefore ? { ...fields, capture_before: captureBefore } : fields);
  if (error && captureBefore && isMissingCaptureBeforeColumn(error)) {
    // The UPDATE failed as a whole, so nothing was written; retry without the new column.
    console.warn('payment_authorizations.capture_before column is missing; recording the authorization without its Stripe deadline. Run payment_authorizations_capture_before.sql.');
    ({ data, error } = await run(fields));
  }
  if (error) throw error;
  return !!data;
}

// True only when the PRIMARY error message says capture_before itself is the missing column:
//   PGRST204 (PostgREST): Could not find the 'capture_before' column of 'payment_authorizations' in the schema cache
//   42703 (Postgres):     column "capture_before" of relation "payment_authorizations" does not exist
//                         column "capture_before" does not exist
// The column name must appear exactly, inside its quotes, in the position that names the missing
// column, so another missing column (e.g. capture_before_backup) never matches. details and hint
// are ignored: PostgREST's hint can suggest capture_before for a DIFFERENT missing column.
// When the message names a table, it must be payment_authorizations (a capture_before column
// missing from any other table is not this fallback's concern); Postgres's form without a
// relation is accepted, since this update only ever targets payment_authorizations.
// Anything else is not retried; the caller throws it as before.
const MISSING_CAPTURE_BEFORE = {
  PGRST204: /^Could not find the 'capture_before' column of 'payment_authorizations' in the schema cache$/,
  42703: /^column "capture_before"(?: of relation "payment_authorizations")? does not exist$/,
};
export function isMissingCaptureBeforeColumn(error) {
  const code = String(error?.code ?? '');
  if (!Object.hasOwn(MISSING_CAPTURE_BEFORE, code) || typeof error.message !== 'string') return false;
  return MISSING_CAPTURE_BEFORE[code].test(error.message.trim());
}

/**
 * Marks a session's row as a confirmed amount mismatch — reached
 * requires_capture, but the authorized amount no longer matches what the
 * quote/package currently compute to. Never captured and never released
 * automatically: the row blocks further checkout (ACTIVE_AUTHORIZATION_
 * STATUSES) until Stripe reports the hold ended (resolveAmountMismatchHold)
 * or a cancellation releases it. Same WHERE-guard reasoning as
 * markAuthorized.
 *
 * stripePaymentIntentId (RA-01 Phase 2B) is the PaymentIntent the webhook
 * verified; recording it is what lets the cancellation flow release this
 * hold and the payment_intent.canceled webhook find this row (Stripe
 * creates the PaymentIntent only when the customer pays, so the row had
 * none before). captureBefore is Stripe's deadline (Phase 1 rules: written
 * only when valid, with the same missing-column fallback as markAuthorized).
 * authorized_at stays empty: a mismatched amount is never accepted terms.
 */
export async function markAmountMismatch(stripeCheckoutSessionId, { detail, stripePaymentIntentId = null, captureBefore = null }) {
  const fields = {
    status: 'amount_mismatch',
    status_reason: detail,
    updated_at: new Date().toISOString(),
  };
  if (stripePaymentIntentId) fields.stripe_payment_intent_id = stripePaymentIntentId;
  const run = (update) => supabase
    .from('payment_authorizations')
    .update(update)
    .eq('stripe_checkout_session_id', stripeCheckoutSessionId)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();
  let { data, error } = await run(captureBefore ? { ...fields, capture_before: captureBefore } : fields);
  if (error && captureBefore && isMissingCaptureBeforeColumn(error)) {
    console.warn('payment_authorizations.capture_before column is missing; recording the amount mismatch without its Stripe deadline. Run payment_authorizations_capture_before.sql.');
    ({ data, error } = await run(fields));
  }
  if (error) throw error;
  return !!data;
}

/**
 * Stripe reports a mismatched hold has ended (expired on its own, or
 * released). Moves the row out of 'amount_mismatch' so the booking can be
 * authorized again, keeping the original mismatch detail and appending how
 * the hold ended. Guarded by status = 'amount_mismatch', so a duplicate or
 * late event, or a cancellation that already claimed the row, is a no-op.
 */
export async function resolveAmountMismatchHold(id, { status, stripeReason, source }) {
  const { data: row, error: readErr } = await supabase
    .from('payment_authorizations')
    .select('status, status_reason')
    .eq('id', id)
    .maybeSingle();
  if (readErr) throw readErr;
  if (!row || row.status !== 'amount_mismatch') return false;
  const at = new Date().toISOString();
  const { data, error } = await supabase
    .from('payment_authorizations')
    .update({
      status,
      status_reason: `${row.status_reason || 'Amount mismatch'} | Hold ended in Stripe (${stripeReason || 'no reason given'}; ${source}).`,
      canceled_at: at,
      updated_at: at,
    })
    .eq('id', id)
    .eq('status', 'amount_mismatch')
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return !!data;
}

/**
 * Finds the current row for a PaymentIntent, so the caller can branch on
 * its existing status before deciding a target status — see
 * stripeWebhookRouter.js for why this matters (distinguishing "was
 * genuinely authorized, now canceled/expired" from "never got authorized
 * at all, this is just a failed/abandoned attempt").
 */
export async function getAuthorizationByPaymentIntent(stripePaymentIntentId) {
  const { data, error } = await supabase
    .from('payment_authorizations')
    .select('id, status')
    .eq('stripe_payment_intent_id', stripePaymentIntentId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Finds the current row for a Checkout Session (used by checkout.session.
 * expired, which has no payment_intent reliably available on an
 * abandoned/never-started session).
 */
export async function getAuthorizationBySession(stripeCheckoutSessionId) {
  const { data, error } = await supabase
    .from('payment_authorizations')
    .select('id, status')
    .eq('stripe_checkout_session_id', stripeCheckoutSessionId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Pure selection logic for stripeWebhookRouter.js's duplicate-authorization
 * defense: given every row currently 'authorized' for one reference_id,
 * decides which one to keep (the earliest by authorized_at — the first
 * authorization to actually land, regardless of the order rows happen to
 * be passed in) and which are duplicates to cancel. Takes no dependency on
 * Supabase or Stripe so it can be unit tested directly.
 */
export function selectDuplicateAuthorizations(authorizedRows) {
  if (!authorizedRows || authorizedRows.length < 2) return { keep: authorizedRows?.[0] || null, duplicates: [] };
  const sorted = [...authorizedRows].sort((a, b) => new Date(a.authorized_at) - new Date(b.authorized_at));
  const [keep, ...duplicates] = sorted;
  return { keep, duplicates };
}

/**
 * Marks a row as a detected duplicate: it independently reached
 * 'authorized', but another row for the same reference_id got there
 * first. Guarded by WHERE status = 'authorized' so this is a safe no-op
 * if a concurrent/retried delivery of the same detection already applied
 * it (or moved it on some other way) — matches applyTerminalStatus's
 * optimistic-concurrency reasoning. The caller is responsible for also
 * canceling the underlying Stripe PaymentIntent (see
 * stripeWebhookRouter.js) — this function only ever updates this table.
 */
export async function markDuplicateCanceled(id, reason) {
  const { error } = await supabase
    .from('payment_authorizations')
    .update({
      status: 'duplicate_canceled',
      status_reason: reason,
      canceled_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('status', 'authorized');
  if (error) throw error;
}

/**
 * Applies a terminal status transition, guarded by the exact prior status
 * the caller read (optimistic concurrency) — if the row has moved on since
 * (e.g. a concurrent webhook already resolved it), this is a safe no-op:
 * the WHERE won't match, 0 rows change, and whichever webhook delivery
 * actually reflects Stripe's current truth will have already applied (or
 * will on its own retry). This is what lets the caller safely branch
 * "was authorized -> canceled/expired" vs "was never authorized -> failed"
 * without a race against a concurrent authorization.
 */
export async function applyTerminalStatus(id, fromStatus, { status, reason, at }) {
  const update = { status, status_reason: reason || null, updated_at: new Date().toISOString() };
  if (status === 'canceled' || status === 'expired' || status === 'failed') update.canceled_at = at;

  const { data, error } = await supabase
    .from('payment_authorizations')
    .update(update)
    .eq('id', id)
    .eq('status', fromStatus)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return !!data;
}

/**
 * Claims the one authorized row for this reference for a capture attempt,
 * atomically flipping it to 'capturing'. WHERE status = 'authorized' is
 * the entire duplicate-capture safeguard: two near-simultaneous requests
 * (a real double-click, or the HubSpot workflow re-firing) can't both
 * match this UPDATE, so at most one ever proceeds to call Stripe. Backed
 * at the database layer by payment_authorizations_active_reference_idx,
 * which also now covers 'capturing'/'captured'/'capture_uncertain' — see
 * payment_authorizations_capture.sql.
 *
 * Returns the row's own id, package, amount_cents, and
 * stripe_payment_intent_id on success (never trust a PaymentIntent ID or
 * amount supplied by the caller — this is the only place those values
 * come from), or null if there was nothing to claim (never authorized,
 * already capturing/captured/uncertain, or a confirmed capture_failed
 * that would need a fresh authorization first).
 */
export async function beginCapture(referenceId) {
  const { data, error } = await supabase
    .from('payment_authorizations')
    .update({ status: 'capturing', updated_at: new Date().toISOString() })
    .eq('reference_id', referenceId)
    .eq('status', 'authorized')
    .select('id, package, amount_cents, stripe_payment_intent_id')
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * beginCapture(), but refused when the booking has a cancellation request. Runs as one database
 * function under the same advisory lock as record_cancellation_request(), so a capture claim and
 * a cancellation request for the same booking can never interleave
 * (booking_cancellations_setup.sql). Returns { blocked, claimed } where claimed has the same
 * shape as beginCapture()'s result, or null.
 */
export async function beginCaptureUnlessCanceled(referenceId) {
  const { data, error } = await supabase.rpc('begin_capture_unless_canceled', { p_reference_id: referenceId });
  if (error) throw error;
  const result = Array.isArray(data) ? data[0] : data;
  return { blocked: !!result?.blocked, claimed: result?.claimed || null };
}

/**
 * Read-only — used only when beginCapture() found nothing to claim, to
 * report WHY (already captured, mid-capture, confirmed failed, or
 * unresolved) instead of a single generic "nothing to capture" message.
 * Returns the most recently created row for this reference, or null if
 * there's never been one at all.
 */
export async function getLatestAuthorization(referenceId) {
  const { data, error } = await supabase
    .from('payment_authorizations')
    .select('status, captured_amount_cents, captured_at')
    .eq('reference_id', referenceId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Confirmed success — either from the direct capture() response, or from
 * an explicit follow-up retrieve() after an ambiguous/timeout response.
 * WHERE status = 'capturing' guards against this running twice for the
 * same row.
 */
export async function markCaptured(id, { capturedAmountCents, capturedAt }) {
  const { error } = await supabase
    .from('payment_authorizations')
    .update({
      status: 'captured',
      captured_amount_cents: capturedAmountCents,
      captured_at: capturedAt,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('status', 'capturing');
  if (error) throw error;
}

/**
 * A clear, certain answer that the capture did not happen — either a
 * direct rejection from Stripe (not ambiguous — see
 * isAmbiguousStripeError in stripeClient.js), or an ambiguous response
 * that a follow-up retrieve() then confirmed was never actually applied.
 * Deliberately does NOT reset status back to 'authorized' — a fresh
 * authorization attempt (a brand new row) is what makes a retry
 * possible, never an automatic reset of this one.
 */
export async function markCaptureFailed(id, reason) {
  const { error } = await supabase
    .from('payment_authorizations')
    .update({
      status: 'capture_failed',
      status_reason: reason,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('status', 'capturing');
  if (error) throw error;
}

/**
 * The capture outcome could not be determined — an ambiguous/timeout
 * response from capture(), AND the follow-up retrieve() either also
 * failed or returned something that doesn't clearly answer the
 * question. Per explicit requirement, this is a dead end: nothing in
 * this codebase ever moves a row out of this status automatically,
 * including back to 'authorized'. Resolving it requires a human to
 * check Stripe directly.
 */
export async function markCaptureUncertain(id, reason) {
  const { error } = await supabase
    .from('payment_authorizations')
    .update({
      status: 'capture_uncertain',
      status_reason: reason,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('status', 'capturing');
  if (error) throw error;
}
