// Payment handling for a booking cancellation: release any uncaptured card hold, verify holds
// that are recorded as gone, and report (never refund) a payment that was already captured.
//
// Authority: only payment_authorizations rows and Stripe's own PaymentIntent/Checkout Session
// state. Nothing from the HubSpot request (and not HubSpot's "Authorized" label) is used as a
// PaymentIntent id or as proof of payment state; the hold label is used only to detect missing
// payment records.
//
// Outcomes (one per booking, worst one wins):
//   hold_released            an uncaptured hold was released now
//   already_released         the hold had already been released (verified in Stripe)
//   hold_expired             the hold expired on its own (verified in Stripe)
//   checkout_closed          an unfinished checkout was closed; no hold ever existed
//   no_payment               no payment was ever started for this booking
//   capture_in_progress      a capture was in flight; re-check shortly (retryable)
//   release_uncertain        Stripe did not confirm the release; re-check (retryable)
//   payment_data_missing     signs of a payment but no usable payment record (review)
//   payment_review_required  an earlier capture has an uncertain outcome (review)
//   refund_review_required   the card was already charged; no automatic refund (review)
import supabase from '../supabaseClient.js';
import { isAmbiguousStripeError } from './stripeClient.js';
import { isExpiryCancellationReason } from './authorizationExpiry.js';
import {
  getAuthorizationsForCancellation,
  claimAuthorizationForRelease,
  finishRelease,
} from './bookingCancellations.js';

export const PAYMENT_OUTCOME_RANK = {
  no_payment: 1,
  checkout_closed: 2,
  hold_expired: 3,
  already_released: 3,
  hold_released: 4,
  capture_in_progress: 5,
  release_uncertain: 6,
  payment_data_missing: 7,
  payment_review_required: 8,
  refund_review_required: 9,
};

/** Payment is settled for cancellation purposes: no hold remains and nothing was charged. */
export const PAYMENT_SETTLED = new Set(['hold_released', 'already_released', 'hold_expired', 'checkout_closed', 'no_payment']);
/** Results that are stored and reused on retry without calling Stripe again. */
export const PAYMENT_FINAL = new Set([...PAYMENT_SETTLED, 'refund_review_required']);
/** Not finished yet; the same request can safely be retried later. */
export const PAYMENT_RETRYABLE = new Set(['capture_in_progress', 'release_uncertain']);

// PaymentIntent statuses Stripe allows cancel() on.
const CANCELABLE_PI_STATUSES = new Set(['requires_capture', 'requires_payment_method', 'requires_confirmation', 'requires_action']);
// Rows that may still carry a live hold or an unfinished checkout.
const RELEASABLE_ROW_STATUSES = new Set(['pending', 'authorized', 'amount_mismatch', 'canceling', 'cancel_uncertain']);
// Rows recorded as no longer holding money, after having reached a real authorization.
const VERIFY_ROW_STATUSES = new Set(['canceled', 'expired', 'capture_failed', 'duplicate_canceled']);

const RELEASE_REASON = 'Hold released: booking canceled (HubSpot Cancellation Request).';

const piIdOf = (v) => (typeof v === 'string' ? v : v?.id || null);

function worst(results) {
  return results.reduce((a, b) => ((PAYMENT_OUTCOME_RANK[b.outcome] || 0) > (PAYMENT_OUTCOME_RANK[a.outcome] || 0) ? b : a));
}

async function safeRetrieve(stripe, piId) {
  try {
    return { pi: await stripe.paymentIntents.retrieve(piId) };
  } catch (err) {
    return { error: err };
  }
}

/** Interprets a PaymentIntent that is no longer cancelable. Writes nothing. */
function settledPiOutcome(row, pi) {
  if (pi.status === 'succeeded') {
    return {
      outcome: 'refund_review_required',
      authorizationId: row.id,
      capturedAmountCents: pi.amount_received ?? row.captured_amount_cents ?? row.amount_cents,
      capturedAt: row.captured_at || null,
      detail: `PaymentIntent for row ${row.id} is captured (succeeded).`,
    };
  }
  if (pi.status === 'canceled') {
    return isExpiryCancellationReason(pi.cancellation_reason)
      ? { outcome: 'hold_expired', authorizationId: row.id, detail: 'Stripe shows the hold expired automatically.' }
      : { outcome: 'already_released', authorizationId: row.id, detail: `Stripe shows the hold was released (${pi.cancellation_reason || 'canceled'}).` };
  }
  return null;
}

/**
 * Releases the PaymentIntent of a row this flow has claimed ('canceling'). Checks Stripe first,
 * cancels only a cancelable PaymentIntent (idempotency key per row, so a retry or a concurrent
 * duplicate request cannot produce a second, different action), and records the confirmed state.
 */
async function releaseClaimedPaymentIntent(stripe, row, piId) {
  const first = await safeRetrieve(stripe, piId);
  if (first.error) {
    await finishRelease(row.id, { status: 'cancel_uncertain', reason: `Could not read PaymentIntent before release: ${first.error.message}` });
    return { outcome: 'release_uncertain', authorizationId: row.id, detail: 'Stripe could not be reached to check the hold.' };
  }
  // A hold existed if the row was ever authorized, or Stripe shows one right now (e.g. checkout
  // completed but the webhook has not been processed yet).
  const neverAuthorized = !row.authorized_at && row.status !== 'amount_mismatch' && first.pi.status !== 'requires_capture';

  let pi = first.pi;
  if (CANCELABLE_PI_STATUSES.has(pi.status)) {
    try {
      pi = await stripe.paymentIntents.cancel(piId, { cancellation_reason: 'requested_by_customer' }, { idempotencyKey: `cancel_${row.id}` });
    } catch (cancelErr) {
      // Ambiguous or not, the safe next step is the same: ask Stripe what is true now.
      const after = await safeRetrieve(stripe, piId);
      if (after.error) {
        await finishRelease(row.id, {
          status: 'cancel_uncertain',
          reason: `Release response ${isAmbiguousStripeError(cancelErr) ? 'was ambiguous' : 'was an error'} (${cancelErr.message}) and the follow-up check failed (${after.error.message}).`,
        });
        return { outcome: 'release_uncertain', authorizationId: row.id, detail: 'Stripe did not confirm whether the hold was released.' };
      }
      pi = after.pi;
      if (CANCELABLE_PI_STATUSES.has(pi.status)) {
        await finishRelease(row.id, { status: 'cancel_uncertain', reason: `Release was not applied (${cancelErr.message}); PaymentIntent is still ${pi.status}.` });
        return { outcome: 'release_uncertain', authorizationId: row.id, detail: `Stripe still shows the hold as ${pi.status}.` };
      }
    }
  }

  if (pi.status === 'canceled') {
    const expired = isExpiryCancellationReason(pi.cancellation_reason);
    const releasedNow = pi.cancellation_reason === 'requested_by_customer' && first.pi.status !== 'canceled';
    await finishRelease(row.id, {
      status: neverAuthorized ? 'failed' : expired ? 'expired' : 'canceled',
      reason: releasedNow ? RELEASE_REASON : `Verified in Stripe during cancellation: canceled (${pi.cancellation_reason || 'unknown reason'}).`,
    });
    if (neverAuthorized) return { outcome: 'checkout_closed', authorizationId: row.id, detail: 'Unfinished payment was canceled before any hold.' };
    if (expired) return { outcome: 'hold_expired', authorizationId: row.id, detail: 'Stripe shows the hold expired automatically.' };
    return releasedNow
      ? { outcome: 'hold_released', authorizationId: row.id, amountCents: row.amount_cents, detail: `Released PaymentIntent for row ${row.id}.` }
      : { outcome: 'already_released', authorizationId: row.id, detail: 'Stripe shows the hold was already released.' };
  }

  if (pi.status === 'succeeded') {
    const amount = pi.amount_received ?? row.amount_cents;
    await finishRelease(row.id, {
      status: 'captured',
      reason: 'Found captured in Stripe while processing a cancellation; refund review required.',
      capturedAmountCents: amount,
      capturedAt: row.captured_at || null,
    });
    return { outcome: 'refund_review_required', authorizationId: row.id, capturedAmountCents: amount, capturedAt: row.captured_at || null, detail: 'Stripe shows the payment captured.' };
  }

  await finishRelease(row.id, { status: 'cancel_uncertain', reason: `PaymentIntent is in status "${pi.status}"; not released automatically.` });
  return { outcome: 'payment_review_required', authorizationId: row.id, detail: `Stripe shows the payment as "${pi.status}", which cannot be released automatically.` };
}

/** A pending row: the customer started checkout but no authorization was recorded yet. */
async function releasePendingCheckout(stripe, row) {
  const sessionId = row.stripe_checkout_session_id;
  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
  } catch (err) {
    await finishRelease(row.id, { status: 'cancel_uncertain', reason: `Could not read Checkout Session: ${err.message}` });
    return { outcome: 'release_uncertain', authorizationId: row.id, detail: 'Stripe could not be reached to check the unfinished checkout.' };
  }

  if (session.status === 'open') {
    try {
      session = await stripe.checkout.sessions.expire(sessionId);
    } catch (err) {
      try {
        session = await stripe.checkout.sessions.retrieve(sessionId);
      } catch {
        await finishRelease(row.id, { status: 'cancel_uncertain', reason: `Closing the checkout failed (${err.message}) and it could not be re-checked.` });
        return { outcome: 'release_uncertain', authorizationId: row.id, detail: 'Stripe did not confirm the unfinished checkout was closed.' };
      }
    }
  }

  if (session.status === 'expired') {
    await finishRelease(row.id, { status: 'failed', reason: 'Checkout closed: booking canceled before payment was authorized.' });
    return { outcome: 'checkout_closed', authorizationId: row.id, detail: 'Unfinished checkout closed.' };
  }
  if (session.status === 'complete') {
    const piId = piIdOf(session.payment_intent) || row.stripe_payment_intent_id;
    if (!piId) {
      await finishRelease(row.id, { status: 'cancel_uncertain', reason: 'Completed Checkout Session has no PaymentIntent.' });
      return { outcome: 'payment_data_missing', authorizationId: row.id, detail: 'Completed checkout without a payment record.' };
    }
    return releaseClaimedPaymentIntent(stripe, row, piId);
  }
  await finishRelease(row.id, { status: 'cancel_uncertain', reason: `Checkout Session is "${session.status}"; could not close it.` });
  return { outcome: 'release_uncertain', authorizationId: row.id, detail: 'Stripe did not confirm the unfinished checkout was closed.' };
}

/** No payment rows at all: genuinely no payment, or payment data missing? */
async function assessNoRecords(referenceId, { hubspotHoldStatus }) {
  const { data: details, error } = await supabase
    .from('booking_details').select('status').eq('reference_id', referenceId).maybeSingle();
  if (error) throw error;
  const signals = [];
  if (details && ['payment_authorized', 'posted_to_central_dispatch'].includes(details.status)) {
    signals.push(`booking details are marked "${details.status}"`);
  }
  if (String(hubspotHoldStatus || '').trim().toLowerCase() === 'authorized') {
    signals.push('HubSpot Customer Card Hold Status says "Authorized"');
  }
  if (signals.length) {
    return { outcome: 'payment_data_missing', detail: `No payment record was found, but ${signals.join(' and ')}.` };
  }
  return { outcome: 'no_payment', detail: 'No payment was ever started for this booking.' };
}

/**
 * Handles payment for a cancellation of `referenceId`. Never captures and never refunds.
 * Returns { outcome, detail, amountCents?, capturedAmountCents?, capturedAt?, authorizationId? }.
 */
export async function releasePaymentForCancellation(referenceId, { stripe, hubspotHoldStatus } = {}) {
  const rows = await getAuthorizationsForCancellation(referenceId);
  if (rows.length === 0) return assessNoRecords(referenceId, { hubspotHoldStatus });

  const captured = rows.find((r) => r.status === 'captured');
  if (captured) {
    return {
      outcome: 'refund_review_required',
      authorizationId: captured.id,
      capturedAmountCents: captured.captured_amount_cents ?? captured.amount_cents,
      capturedAt: captured.captured_at || null,
      detail: 'Payment was already captured.',
    };
  }

  // A capture claimed the hold before this cancellation: never touch that row; report what
  // Stripe shows so a charged payment is never described as a released hold.
  const capturing = rows.find((r) => r.status === 'capturing');
  if (capturing) {
    const { pi } = await safeRetrieve(stripe, capturing.stripe_payment_intent_id);
    if (pi?.status === 'succeeded') {
      return { outcome: 'refund_review_required', authorizationId: capturing.id, capturedAmountCents: pi.amount_received ?? capturing.amount_cents, capturedAt: null, detail: 'A capture finished while the cancellation was processed.' };
    }
    return { outcome: 'capture_in_progress', authorizationId: capturing.id, detail: 'A capture was in progress when the cancellation arrived.' };
  }

  const uncertainCapture = rows.find((r) => r.status === 'capture_uncertain');
  if (uncertainCapture) {
    const { pi } = await safeRetrieve(stripe, uncertainCapture.stripe_payment_intent_id);
    if (pi?.status === 'succeeded') {
      return { outcome: 'refund_review_required', authorizationId: uncertainCapture.id, capturedAmountCents: pi.amount_received ?? uncertainCapture.amount_cents, capturedAt: null, detail: 'An earlier uncertain capture did succeed.' };
    }
    return { outcome: 'payment_review_required', authorizationId: uncertainCapture.id, detail: `An earlier capture attempt has an uncertain outcome (Stripe status: ${pi?.status || 'unavailable'}).` };
  }

  const results = [];
  for (const row of rows) {
    if (RELEASABLE_ROW_STATUSES.has(row.status)) {
      if (row.status !== 'canceling' && !(await claimAuthorizationForRelease(row.id, row.status))) {
        // Someone else (a capture or webhook) changed this row first; start over from fresh data.
        return releasePaymentForCancellation(referenceId, { stripe, hubspotHoldStatus });
      }
      if (row.status === 'pending') {
        results.push(await releasePendingCheckout(stripe, row));
      } else if (!row.stripe_payment_intent_id) {
        await finishRelease(row.id, { status: 'cancel_uncertain', reason: 'Authorization row has no PaymentIntent id.' });
        results.push({ outcome: 'payment_data_missing', authorizationId: row.id, detail: 'An authorization record has no Stripe payment id.' });
      } else {
        results.push(await releaseClaimedPaymentIntent(stripe, row, row.stripe_payment_intent_id));
      }
      continue;
    }

    if (VERIFY_ROW_STATUSES.has(row.status) && row.authorized_at && row.stripe_payment_intent_id) {
      const { pi, error } = await safeRetrieve(stripe, row.stripe_payment_intent_id);
      if (error) {
        results.push({ outcome: 'release_uncertain', authorizationId: row.id, detail: 'Stripe could not be reached to verify a released hold.' });
        continue;
      }
      if (CANCELABLE_PI_STATUSES.has(pi.status)) {
        // Recorded as gone but Stripe still holds it (e.g. a capture that failed on amount).
        if (await claimAuthorizationForRelease(row.id, row.status)) {
          results.push(await releaseClaimedPaymentIntent(stripe, row, row.stripe_payment_intent_id));
        } else {
          return releasePaymentForCancellation(referenceId, { stripe, hubspotHoldStatus });
        }
        continue;
      }
      results.push(settledPiOutcome(row, pi) || { outcome: 'payment_review_required', authorizationId: row.id, detail: `Stripe shows "${pi.status}" for a hold recorded as ${row.status}.` });
    }
  }

  if (results.length === 0) {
    // Only never-authorized attempts (declined/abandoned checkouts) exist.
    return { outcome: 'no_payment', detail: 'No card hold was ever placed for this booking.' };
  }
  return worst(results);
}
