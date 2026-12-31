// Stripe webhook handling. MUST be mounted in index.js BEFORE the global
// express.json() middleware — signature verification needs the exact raw
// request body, which express.json() would otherwise already have parsed
// and consumed by the time a request reaches here. This router defines
// its own express.raw() for the webhook route specifically rather than
// relying on anything mounted elsewhere, so it works correctly regardless
// of what else is registered, as long as this router itself is mounted
// early (see index.js).
import express from 'express';
import supabase from '../supabaseClient.js';
import { getStripeClient, getStripeEnvironment } from '../utils/stripeClient.js';
import {
  markAuthorized,
  markAmountMismatch,
  markDuplicateCanceled,
  selectDuplicateAuthorizations,
  getAuthorizationByPaymentIntent,
  getAuthorizationBySession,
  applyTerminalStatus,
  noteFailedPaymentAttempt,
  resolveAmountMismatchHold,
  hasActiveAuthorization,
} from '../utils/paymentAuthorizations.js';
import {
  lockBookingDetailsForAuthorizedPayment,
  unlockBookingDetailsAfterAuthorizationLoss,
} from '../utils/bookingDetails.js';
import { syncCardHoldStatusToHubspot } from '../utils/hubspotTickets.js';
import { readCaptureBefore } from '../utils/captureDeadline.js';
import { isExpiryCancellationReason } from '../utils/authorizationExpiry.js';
import { reportUntrackedHold } from '../payments/untrackedHoldReports.js';
import { resolveAuthorizationTerms, releaseBookingAfterAuthorizationLoss } from '../utils/bookingTerms.js';
import { recordJourneyEvent } from '../utils/journeyEvents.js';
import {
  getCancellationRequest,
  claimAuthorizationForRelease,
  finishRelease,
  saveCancellationProgress,
} from '../utils/bookingCancellations.js';

const router = express.Router();

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

// Re-derives the expected amount from CURRENT quotes/booking_selections
// data, independent of whatever was stored when the session was created —
// catches the case where pricing or the selected package changed in the
// time between session creation and the customer completing payment.
// When the booking is renewing an expired authorization, the expected amount
// is the accepted one (resolveAuthorizationTerms), the same rule checkout uses.
export async function getCurrentExpectedAmountCents(referenceId) {
  const { data: quoteRow, error: quoteErr } = await supabase
    .from('quotes')
    .select('silver_paid_to_ra, gold_total_price')
    .eq('reference_id', referenceId)
    .maybeSingle();
  if (quoteErr) throw quoteErr;
  if (!quoteRow) return null;

  const { data: selection, error: selectionErr } = await supabase
    .from('booking_selections')
    .select('package')
    .eq('reference_id', referenceId)
    .maybeSingle();
  if (selectionErr) throw selectionErr;
  if (!selection) return null;

  const quote = { silverFee: quoteRow.silver_paid_to_ra, goldTotal: quoteRow.gold_total_price };
  const { amountCents } = await resolveAuthorizationTerms(referenceId, selection.package, quote);
  return amountCents;
}

router.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const signature = req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error('STRIPE_WEBHOOK_SECRET is not configured on the server.');
    return res.status(500).send('Webhook not configured.');
  }

  let event;
  try {
    const stripe = getStripeClient();
    event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
  } catch (err) {
    console.error('Stripe webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook signature verification failed.`);
  }

  // Defense in depth beyond the startup key/environment check in
  // stripeClient.js: confirm this specific EVENT's own livemode flag
  // matches what this server is configured to process. A mismatch means
  // the webhook secret and the API key are pointed at different Stripe
  // environments — refuse rather than silently record a live event as a
  // sandbox one or vice versa.
  const expectedLive = getStripeEnvironment() === 'live';
  if (event.livemode !== expectedLive) {
    console.error(
      `Stripe webhook event ${event.id} livemode=${event.livemode} does not match this server's configured environment (expected live=${expectedLive}). Refusing to process.`
    );
    return res.status(400).send('Event environment mismatch.');
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        await handleCheckoutSessionCompleted(event.data.object);
        break;
      }

      // The customer's card was declined, or another failure occurred
      // during the Checkout page itself. This does NOT end the attempt:
      // Stripe returns the PaymentIntent to requires_payment_method "so that
      // the payment can be retried", and the Checkout Session stays open and
      // payable until it completes or expires. So the row stays 'pending' and
      // keeps tracking that session (a retry in it is then recorded normally,
      // a cancellation still closes it, and no second session can be opened
      // for the booking while it is payable). Only checkout.session.expired
      // (or a canceled PaymentIntent) ends a pending attempt.
      case 'payment_intent.payment_failed': {
        const paymentIntent = event.data.object;
        // Journey analytics: each failed attempt once (Stripe may redeliver the event).
        void recordJourneyEvent(String(paymentIntent.metadata?.reference_id || ''), 'payment_failed', {
          pkg: paymentIntent.metadata?.package,
          detail: { stage: 'checkout' },
          dedupeSuffix: `checkout:${event.id}`,
        });
        const existing = await getAuthorizationByPaymentIntent(paymentIntent.id);
        if (!existing) {
          // Usual for a first decline: the row is keyed by Checkout Session and
          // gets its PaymentIntent id only when the session completes. Nothing
          // to change either way.
          console.log(`payment_intent.payment_failed for ${paymentIntent.id}: no row keyed by this PaymentIntent; the open Checkout Session stays tracked.`);
          break;
        }
        // Guarded on 'pending': a delayed or duplicate failure event never
        // touches an authorized, captured, released or closed row.
        await noteFailedPaymentAttempt(existing.id, paymentIntent.last_payment_error?.message || 'Payment attempt failed');
        break;
      }

      // The Checkout Session's own 24-hour window lapsed with no payment
      // ever completed — distinct from a PaymentIntent that was genuinely
      // authorized and later expired after 7 days uncaptured.
      case 'checkout.session.expired': {
        await handleCheckoutSessionExpired(event.data.object);
        break;
      }

      case 'payment_intent.canceled': {
        await handlePaymentIntentCanceled(event.data.object);
        break;
      }

      default:
        // Not every Stripe event is relevant to this flow — unhandled
        // types are intentionally ignored, not an error.
        break;
    }

    res.json({ received: true });
  } catch (err) {
    console.error('Stripe webhook handling error:', err);
    // 500 so Stripe retries — the duplicate-delivery handling above is
    // exactly what makes a retry here safe.
    res.status(500).send('Webhook handler error.');
  }
});

// ---------------------------------------------------------------------------------------------
// Event handlers, shared by the webhook above and by authorization reconciliation
// (payments/authorizationReconciler.js), which passes the same Stripe objects after retrieving
// them itself when a webhook was missed. Every write is guarded on the row's current status, so
// whichever of the two runs second changes nothing. Each returns a short outcome code; the
// webhook ignores it.

/**
 * checkout.session.completed. Records the authorization (or an amount mismatch) after verifying
 * the PaymentIntent in Stripe and every booking, pricing, amount and cancellation rule.
 *
 * options.stripe: the Stripe client to use (default: the server's client).
 * options.reconciliation: true when called by reconciliation. The handler then never initiates a
 *   financial action: a hold for a canceled booking is left untouched for the cancellation flow
 *   (and reported) instead of being released, and a detected duplicate authorization is reported
 *   instead of being canceled. Reconciliation also passes a read-only Stripe client, so any other
 *   Stripe action would fail rather than run. It does not write HubSpot either: Card Hold Status
 *   is corrected only by reconciliation's own HubSpot pass, with its safeguards.
 */
export async function handleCheckoutSessionCompleted(session, { stripe = getStripeClient(), reconciliation = false } = {}) {
  const referenceId = session.client_reference_id;
  const paymentIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;

  if (!paymentIntentId) {
    console.error('checkout.session.completed with no payment_intent for session', session.id);
    return 'no_payment_intent';
  }

  // Never trust the session object alone as proof of authorization —
  // retrieve the PaymentIntent directly from Stripe and confirm its
  // actual current status before recording anything as authorized.
  // latest_charge is expanded in this same request (no extra Stripe
  // call) so Stripe's actual capture deadline can be recorded below.
  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });

  if (paymentIntent.status !== 'requires_capture') {
    console.error(
      `PaymentIntent ${paymentIntentId} for ${referenceId} has status "${paymentIntent.status}", not requires_capture — not recording as authorized.`
    );
    return 'not_requires_capture';
  }

  // Amount verification: the authorized amount must match what the
  // currently selected package/approved quote actually computes to
  // — not just what Stripe's own session and PaymentIntent agree
  // with each other on, which only proves internal Stripe
  // consistency, not that the amount is still correct on our side.
  const expectedCents = await getCurrentExpectedAmountCents(referenceId);
  if (expectedCents == null) {
    console.error(`Could not re-derive an expected amount for ${referenceId} (missing quote or selection) — not recording as authorized.`);
    return 'no_expected_amount';
  }
  if (paymentIntent.amount !== expectedCents) {
    console.error(
      `Amount mismatch for ${referenceId}: PaymentIntent authorized ${paymentIntent.amount}, current package/quote computes ${expectedCents}. Flagging for manual review, not recording as authorized.`
    );
    // The hold is live in Stripe: record its PaymentIntent and deadline so the row blocks
    // further checkout, a cancellation can release it, and its expiry can be recognised.
    // Never captured or released automatically.
    const { captureBefore: mismatchDeadline } = readCaptureBefore(paymentIntent, { nowMs: Date.now() });
    await markAmountMismatch(session.id, {
      detail: `PaymentIntent amount ${paymentIntent.amount} does not match currently expected ${expectedCents}`,
      stripePaymentIntentId: paymentIntentId,
      captureBefore: mismatchDeadline,
    });
    return 'amount_mismatch';
  }

  // The booking was canceled while this checkout was still open (the checkout guard only
  // stops NEW sessions). Release this hold instead of recording it as authorized. The row
  // is claimed first (pending -> canceling), so this and the cancellation flow never both act.
  if (await getCancellationRequest(referenceId)) {
    if (reconciliation) {
      // Reconciliation never releases a hold. The row stays 'pending', so the cancellation flow
      // (which closes or releases pending attempts) or staff handle it.
      return 'canceled_booking_review';
    }
    const row = await getAuthorizationBySession(session.id);
    if (row?.status === 'pending' && (await claimAuthorizationForRelease(row.id, 'pending'))) {
      let released = false;
      try {
        const canceled = await stripe.paymentIntents.cancel(
          paymentIntentId,
          { cancellation_reason: 'requested_by_customer' },
          { idempotencyKey: `cancel_${row.id}` }
        );
        released = canceled?.status === 'canceled';
      } catch (cancelErr) {
        console.error(`Could not release hold ${paymentIntentId} for canceled booking ${referenceId}:`, cancelErr.message);
      }
      await finishRelease(row.id, released
        ? { status: 'canceled', reason: 'Released automatically: the booking was canceled before this authorization completed.' }
        : { status: 'cancel_uncertain', reason: 'Booking canceled while checkout was open; releasing this hold was not confirmed. Check Stripe.' });
      if (!released) {
        // Make the next cancellation run re-check payment instead of reusing a final result.
        await saveCancellationProgress(referenceId, { payment_outcome: null, last_error: 'A hold placed after cancellation could not be released automatically.' })
          .catch((e) => console.error(`Could not flag cancellation ${referenceId} for re-check:`, e.message));
      }
    }
    return 'canceled_booking';
  }

  const authorizedAt = new Date();
  const expiresAtEstimate = new Date(authorizedAt.getTime() + SEVEN_DAYS_MS);
  // Stripe's actual deadline, or null (never the estimate). A missing
  // or unusable value never blocks recording the authorization.
  const { captureBefore, reason: captureBeforeReason } = readCaptureBefore(paymentIntent, { nowMs: authorizedAt.getTime() });
  const applied = await markAuthorized(session.id, {
    stripePaymentIntentId: paymentIntentId,
    authorizedAt: authorizedAt.toISOString(),
    expiresAtEstimate: expiresAtEstimate.toISOString(),
    captureBefore,
  });
  if (applied && !captureBefore) {
    // Reason code only; no charge or card data is logged.
    console.warn(`Stripe capture deadline not recorded for ${referenceId} (${captureBeforeReason}); authorization recorded without it.`);
  }
  if (!applied) {
    // Usually a duplicate delivery of this same event (row already
    // authorized or beyond), or a cancellation that already claimed the
    // row and releases this hold itself. A missing or 'failed' row
    // means Stripe holds money this table does not track: never altered
    // automatically here, but reported plainly so staff can act.
    const current = await getAuthorizationBySession(session.id);
    if (current && current.status !== 'failed') {
      console.log(`checkout.session.completed for ${session.id} did not change any row (already ${current.status}).`);
      return 'unchanged';
    }
    console.error(`Untracked Stripe hold: session ${session.id} for ${referenceId} completed with PaymentIntent ${paymentIntentId} in requires_capture, but its payment record is ${current ? `"${current.status}"` : 'missing'}. Not recorded or released automatically; staff review required.`);
    // Internal staff alert when alerts are enabled; never throws or waits.
    reportUntrackedHold({ sessionId: session.id, referenceId, paymentIntentId, recordStatus: current?.status ?? null });
    return 'untracked_hold';
  }

  // Duplicate-authorization defense in depth: payment_authorizations_
  // dedupe.sql's partial unique index (unique on reference_id WHERE
  // status in ('pending','authorized')) should make it impossible
  // for two rows for the same reference to both reach 'authorized',
  // but this closes the gap for anything that predates that
  // migration, or any other path that somehow still got here twice.
  // Keep only the earliest-authorized row for this reference, and
  // safely cancel (never capture) every later PaymentIntent.
  const { data: authorizedRows, error: dupErr } = await supabase
    .from('payment_authorizations')
    .select('id, stripe_payment_intent_id, authorized_at')
    .eq('reference_id', referenceId)
    .eq('status', 'authorized');
  if (dupErr) throw dupErr;

  const { keep, duplicates } = selectDuplicateAuthorizations(authorizedRows);
  for (const dup of duplicates) {
    if (reconciliation) {
      // Never canceled by reconciliation: reported for staff.
      console.error(
        `Duplicate authorization detected for ${referenceId} during reconciliation: PaymentIntent ${dup.stripe_payment_intent_id} (row ${dup.id}) and the earliest authorization (row ${keep.id}) are both live. Not canceled automatically; staff review required.`
      );
      continue;
    }
    console.error(
      `Duplicate authorization detected for ${referenceId}: canceling PaymentIntent ${dup.stripe_payment_intent_id} (row ${dup.id}), keeping the earliest authorization (row ${keep.id}).`
    );
    try {
      await stripe.paymentIntents.cancel(dup.stripe_payment_intent_id);
    } catch (cancelErr) {
      console.error(
        `Failed to cancel duplicate PaymentIntent ${dup.stripe_payment_intent_id} for ${referenceId} (it will still auto-expire in 7 days uncaptured if this cancel never succeeds):`,
        cancelErr
      );
    }
    try {
      await markDuplicateCanceled(
        dup.id,
        `Automatically canceled: reference ${referenceId} already had an earlier authorization (row ${keep.id}).`
      );
    } catch (markErr) {
      console.error(`Failed to mark duplicate row ${dup.id} as duplicate_canceled for ${referenceId}:`, markErr);
    }
  }

  // Locks the approved pickup/delivery details now that payment is
  // authorized — see lockBookingDetailsForAuthorizedPayment for why
  // this is what makes them immutable going forward. Logged, not
  // thrown: payment_authorizations is already the source of truth
  // for the authorization itself, and must not be rolled back or
  // retried over a failure in this separate, non-critical table.
  try {
    await lockBookingDetailsForAuthorizedPayment(referenceId);
  } catch (lockErr) {
    console.error(`Failed to lock booking_details for ${referenceId} after authorization:`, lockErr);
  }

  // Employee-facing HubSpot display of the card hold. Never
  // throws — see syncCardHoldStatusToHubspot. (Reconciliation leaves this to its HubSpot pass.)
  if (!reconciliation) await syncCardHoldStatusToHubspot(referenceId, 'Authorized');
  // Journey analytics (once per quote; never awaited). An authorization
  // completes the booking; it is not collected revenue (see payment_captured).
  void recordJourneyEvent(referenceId, 'payment_authorized', { pkg: session.metadata?.package, detail: { amount_cents: paymentIntent.amount } });
  void recordJourneyEvent(referenceId, 'booking_completed', { pkg: session.metadata?.package });
  return 'authorized';
}

/** checkout.session.expired: a pending attempt whose session ended unpaid becomes 'failed'. */
export async function handleCheckoutSessionExpired(session) {
  const existing = await getAuthorizationBySession(session.id);
  if (!existing) {
    console.error('checkout.session.expired for unknown session', session.id);
    return 'unknown';
  }
  if (existing.status !== 'pending') return 'unchanged'; // already resolved otherwise
  const applied = await applyTerminalStatus(existing.id, 'pending', {
    status: 'failed',
    reason: 'Checkout session expired without completing payment',
    at: new Date().toISOString(),
  });
  return applied ? 'failed' : 'unchanged';
}

/**
 * payment_intent.canceled. Covers distinct cases, told apart by the row's status BEFORE
 * this event, not by cancellation_reason alone:
 *   - was 'authorized' (really did reach requires_capture, Stripe
 *     now reports it canceled) -> a real authorization was lost.
 *     'expired' if Stripe let it lapse (reason 'automatic' or
 *     'expired', see authorizationExpiry.js), 'canceled' if it was
 *     released. Stripe's own reason is stored unchanged either way.
 *   - was 'pending' (never reached requires_capture at all) -> this
 *     was never a real authorization in the first place; 'failed',
 *     not 'expired', so it doesn't read as "a hold was lost" when
 *     none ever existed.
 * Never initiates a Stripe action.
 *
 * options.reconciliation: true when called by reconciliation. Then HubSpot is not written (its
 * HubSpot pass corrects Card Hold Status with its own safeguards), the booking is unlocked only if
 * no other authorization for it is active, and a capture-failed row is left to the normal flow.
 */
export async function handlePaymentIntentCanceled(paymentIntent, { reconciliation = false } = {}) {
  const existing = await getAuthorizationByPaymentIntent(paymentIntent.id);
  if (!existing) {
    console.error('payment_intent.canceled for unknown PaymentIntent', paymentIntent.id);
    return 'unknown';
  }

  const reason = paymentIntent.cancellation_reason || null;
  if (existing.status === 'authorized') {
    const status = isExpiryCancellationReason(reason) ? 'expired' : 'canceled';
    const applied = await applyTerminalStatus(existing.id, 'authorized', {
      status,
      reason,
      at: new Date().toISOString(),
    });

    // A real authorization was just lost — reopen booking_details
    // for a new payment attempt. metadata.reference_id is set on the
    // PaymentIntent at session creation (bookingRouter.js), so it's
    // available directly on this event without an extra lookup.
    if (applied) {
      const referenceId = paymentIntent.metadata?.reference_id;
      if (referenceId) {
        if (reconciliation && (await hasActiveAuthorization(referenceId))) {
          // Never unlock over another live authorization for this booking.
          return status;
        }
        try {
          await unlockBookingDetailsAfterAuthorizationLoss(referenceId);
        } catch (unlockErr) {
          console.error(`Failed to unlock booking_details for ${referenceId} after authorization loss:`, unlockErr);
        }

        // A real hold was just lost — make sure the employee-facing
        // status reflects that rather than incorrectly staying
        // "Authorized". Never throws. (Reconciliation leaves this to its HubSpot pass.)
        if (!reconciliation) await syncCardHoldStatusToHubspot(referenceId, 'Not Authorized');
      } else {
        console.error(`payment_intent.canceled for ${paymentIntent.id} has no metadata.reference_id — cannot unlock booking_details.`);
      }
      return status;
    }
    return 'unchanged';
  }
  if (existing.status === 'capture_failed') {
    if (reconciliation) return 'capture_failed_review'; // left to the normal flow
    // Cancel/capture race: the capture attempt already failed against this
    // canceled PaymentIntent. Nothing was charged; make the booking renewable
    // again and show "Not Authorized" in HubSpot (no-op if already done or if
    // another authorization is active).
    await releaseBookingAfterAuthorizationLoss(paymentIntent.metadata?.reference_id);
    return 'capture_failed_released';
  }
  if (existing.status === 'amount_mismatch') {
    // A mismatched hold ended (expired, or released outside the cancellation flow). The
    // booking may be authorized again; the mismatch detail is kept. The booking was never
    // locked and HubSpot never showed it as Authorized, so nothing else changes.
    const resolved = await resolveAmountMismatchHold(existing.id, {
      status: isExpiryCancellationReason(reason) ? 'expired' : 'canceled',
      stripeReason: reason,
      source: 'payment_intent.canceled',
    });
    return resolved ? 'mismatch_resolved' : 'unchanged';
  }
  if (existing.status === 'pending') {
    const applied = await applyTerminalStatus(existing.id, 'pending', {
      status: 'failed',
      reason,
      at: new Date().toISOString(),
    });
    return applied ? 'failed' : 'unchanged';
  }
  // Any other existing status: already terminal, nothing to do —
  // duplicate or out-of-order delivery of an event whose outcome
  // was already applied.
  return 'unchanged';
}

export default router;
