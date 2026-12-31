import express from 'express';
import supabase from '../supabaseClient.js';
import { generateBookingUrls } from '../utils/bookingLinks.js';
import {
  APPROVED_PRICING_STATUS,
  PRICING_INCOMPLETE_STATUS,
  eligiblePackages,
  goldOnlyCompletenessEnabled,
  isGoldOnlyDelivery,
  pricingHoldReason,
  pricingComplete as isPricingComplete,
} from '../utils/quoteEligibility.js';
import { recordJourneyEvent } from '../utils/journeyEvents.js';

// Manual-market hold (quoteEligibility.js pricingHoldReason): the sync's
// response value and the analytics outcome for each reason.
const HELD_FOR_REVIEW = Object.freeze({
  usvi: 'usvi_pricing_unverified',
  puerto_rico: 'puerto_rico_pricing_unverified',
  hawaii: 'hawaii_pricing_unverified',
  unrecognized_location: 'location_unrecognized',
});
const HOLD_EVENT_KIND = Object.freeze({
  usvi: 'usvi_hold',
  puerto_rico: 'puerto_rico_hold',
  hawaii: 'hawaii_hold',
  unrecognized_location: 'location_hold',
});
import { getStripeClient, isAmbiguousStripeError } from '../utils/stripeClient.js';
import { checkCaptureReadiness, releaseBookingAfterAuthorizationLoss } from '../utils/bookingTerms.js';
import { beginCaptureUnlessCanceled, getLatestAuthorization, markCaptured, markCaptureFailed, markCaptureUncertain } from '../utils/paymentAuthorizations.js';
import { finalizeCaptureOutcome, resolveTicketId, getLatestTrackingStatusFromHubspot } from '../utils/hubspotTickets.js';
import { getCancellationRequest } from '../utils/bookingCancellations.js';
import { processCancellationRequest } from '../utils/cancellationFlow.js';
import { ALLOWED_STATUSES } from './shipmentsRouter.js';
import { notifyShipmentStatusChange } from '../notifications/shipmentStatusNotifications.js';

const router = express.Router();

const APPROVED_VALUE = process.env.HUBSPOT_APPROVED_STATUS_VALUE || 'Approved';

// Each HubSpot-triggered endpoint gets its own secret, so one can be
// rotated without affecting the other — the capture endpoint moves real
// money and deliberately doesn't share a trust boundary with the pricing
// sync.
export function requireSharedSecret(envVarName) {
  return (req, res, next) => {
    const expected = process.env[envVarName];
    if (!expected) {
      console.error(`${envVarName} is not configured on the server.`);
      return res.status(500).json({ error: 'Sync endpoint is not configured.' });
    }
    const provided = req.get('X-Webhook-Secret');
    if (!provided || provided !== expected) {
      return res.status(401).json({ error: 'Unauthorized.' });
    }
    next();
  };
}

const requireWebhookSecret = requireSharedSecret('HUBSPOT_SYNC_WEBHOOK_SECRET');
const requireCaptureWebhookSecret = requireSharedSecret('HUBSPOT_CAPTURE_WEBHOOK_SECRET');
const requireTrackingWebhookSecret = requireSharedSecret('HUBSPOT_TRACKING_WEBHOOK_SECRET');
// Own secret: cancellation releases holds and must not share a trust boundary with capture.
const requireCancellationWebhookSecret = requireSharedSecret('HUBSPOT_CANCELLATION_WEBHOOK_SECRET');

function toNumberOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * POST /api/integrations/hubspot-pricing
 *
 * Called by Zapier whenever a HubSpot ticket's CD Pricing Status property
 * changes. See the summary for the exact Zap configuration this expects
 * (trigger scoping, payload shape, and why hs_lastmodifieddate must come
 * from the trigger step itself, not a re-fetched "current ticket" lookup).
 */
router.post('/hubspot-pricing', requireWebhookSecret, async (req, res) => {
  try {
    const body = req.body || {};

    const quoteNumber = safeUpper(body.quote_number);
    if (!/^RA-\d{5,12}$/i.test(quoteNumber)) {
      return res.status(400).json({ error: 'quote_number is missing or not a valid RA reference.' });
    }

    const lastModified = body.hs_lastmodifieddate ? new Date(body.hs_lastmodifieddate) : null;
    if (!lastModified || Number.isNaN(lastModified.getTime())) {
      return res.status(400).json({ error: 'hs_lastmodifieddate is missing or not a valid date.' });
    }

    const { data: quote, error: fetchErr } = await supabase
      .from('quotes')
      // pickup_state and delivery_state: both needed by the manual-market hold.
      .select('id, reference_id, pricing_synced_at, pricing_status, pickup_state, delivery_state, gold_total_price, silver_total_price, silver_paid_to_ra, silver_paid_to_carrier')
      .eq('reference_id', quoteNumber)
      .maybeSingle();
    if (fetchErr) throw fetchErr;
    if (!quote) return res.status(404).json({ error: 'No quote matches that reference.' });

    const goldOnly = isGoldOnlyDelivery(quote.delivery_state);

    // Reject stale/duplicate/out-of-order automation runs: only apply this
    // update if it is strictly newer than whatever we last applied for this
    // quote. This is what stops an older "Approved" event that arrives late
    // from clobbering a newer "Review Required" state. Pricing itself is
    // NEVER re-applied here, regardless of what's in this request's body —
    // that's the whole point of this guard.
    if (quote.pricing_synced_at && new Date(quote.pricing_synced_at).getTime() >= lastModified.getTime()) {
      // Still safe to hand back booking URLs on a duplicate, but only if
      // the quote is ALREADY approved, with complete pricing, from whatever
      // sync actually applied this pricing_synced_at value (the same rule
      // the booking routes use: eligiblePackages). The signed link encodes
      // no pricing data (see bookingLinks.js) — regenerating it here trusts
      // nothing from this (possibly stale) request body. Never generated for
      // anything other than a currently-approved quote.
      const alreadyApproved = eligiblePackages(quote).length > 0;
      const bookingUrls = alreadyApproved ? bookingLinkFields(quote.reference_id, goldOnly) : {};
      return res.status(200).json({ ok: true, applied: false, reason: 'stale_or_duplicate', ...bookingUrls });
    }

    const cdStatusRaw = safe(body.cd_pricing_status);
    const isApproved = cdStatusRaw.toLowerCase() === APPROVED_VALUE.toLowerCase();

    const goldTotal = toNumberOrNull(body.gold_package__total_price);
    const silverTotal = toNumberOrNull(body.silver_package__total_price);
    const silverToRa = toNumberOrNull(body.silver_package__paid_to_ra);
    const silverToCarrier = toNumberOrNull(body.silver_package__paid_to_carrier);
    // Every value must be a positive number. A Gold-only quote needs only the
    // Gold total when PRICING_GOLD_ONLY_COMPLETENESS is on (see quoteEligibility.js).
    const pricingComplete = isPricingComplete(
      { goldTotal, silverTotal, silverToRa, silverToCarrier },
      { goldOnly, goldOnlyNeedsGoldOnly: goldOnlyCompletenessEnabled() },
    );

    const bookable = isApproved && pricingComplete;

    const update = {
      gold_total_price: goldTotal,
      silver_total_price: silverTotal,
      silver_paid_to_ra: silverToRa,
      silver_paid_to_carrier: silverToCarrier,
      pricing_synced_at: lastModified.toISOString(),
      // Explicitly revokes booking eligibility the moment HubSpot no longer
      // says Approved, or if the pricing fields aren't all valid yet — this
      // table has no other place that ever sets pricing_status, so there's
      // no other path by which eligibility could be silently restored.
      // Approved-but-incomplete gets its own status, never HubSpot's raw
      // value, so it can't be read as an approval anywhere.
      pricing_status: bookable
        ? APPROVED_PRICING_STATUS
        : (isApproved ? PRICING_INCOMPLETE_STATUS : (cdStatusRaw || 'review_required')),
    };

    const { error: updateErr } = await supabase.from('quotes').update(update).eq('id', quote.id);
    if (updateErr) throw updateErr;

    // Manual-market pricing safeguard (USVI, Puerto Rico, Hawaii, or a missing
    // or unrecognized state): the approval and prices are stored exactly as
    // received, but no booking links are returned, so neither the quote email
    // nor online booking can use an unverified amount. Staff quote these manually.
    const holdReason = bookable ? pricingHoldReason(quote) : null;
    const marketHold = holdReason !== null;

    // Journey analytics: first approval, or first review/incomplete outcome
    // (each recorded once per quote; never awaited).
    if (marketHold) {
      void recordJourneyEvent(quote.reference_id, 'pricing_review', { detail: { kind: HOLD_EVENT_KIND[holdReason] } });
    } else if (bookable) {
      void recordJourneyEvent(quote.reference_id, 'pricing_approved', { detail: { gold_only: goldOnly } });
    } else {
      void recordJourneyEvent(quote.reference_id, 'pricing_review', { detail: { kind: isApproved ? 'incomplete' : 'review' } });
    }

    if (isApproved && !pricingComplete) {
      // Recorded as not-bookable above, but this combination (Approved +
      // incomplete pricing) is a genuine anomaly worth surfacing in the Zap's
      // run history rather than silently swallowing.
      return res.status(422).json({
        ok: true,
        applied: true,
        pricingStatus: update.pricing_status,
        error: 'Status is Approved but one or more pricing fields are missing or invalid; booking eligibility was not granted.',
      });
    }

    if (marketHold) {
      return res.status(200).json({ ok: true, applied: true, pricingStatus: update.pricing_status, heldForReview: HELD_FOR_REVIEW[holdReason] });
    }
    const bookingUrls = bookable ? bookingLinkFields(quote.reference_id, goldOnly) : {};
    return res.status(200).json({ ok: true, applied: true, pricingStatus: update.pricing_status, ...bookingUrls });
  } catch (err) {
    console.error('HubSpot pricing sync error', err);
    return res.status(500).json({ error: 'Unable to process pricing sync.' });
  }
});

// Booking-link fields returned to the Zap. Both URLs are always returned for
// an approved quote, because the HubSpot "Approved Quote Email" workflow only
// enrolls a ticket once both are written. For a Gold-only quote the Silver
// link still opens the booking page, which refuses Silver server-side and
// points the customer to Gold. goldOnly and eligiblePackages let the Zap and
// the email template show Gold only.
function bookingLinkFields(referenceId, goldOnly) {
  return {
    ...generateBookingUrls(referenceId, undefined, { source: 'email' }),
    goldOnly,
    eligiblePackages: goldOnly ? ['gold'] : ['silver', 'gold'],
  };
}

// Maps a row's current status, when beginCapture() found nothing to
// claim, to one of this endpoint's distinguished outcomes.
const STATUS_TO_RESULT = {
  captured: 'already_captured',
  capturing: 'capture_in_progress',
  capture_failed: 'capture_failed',
  capture_uncertain: 'capture_uncertain',
  canceling: 'cancellation_requested',
  cancel_uncertain: 'cancellation_requested',
};

const RESULT_MESSAGES = {
  already_captured: 'This booking has already been captured.',
  capture_in_progress: 'A capture is already in progress for this booking. Try again shortly.',
  capture_failed:
    'The prior authorization could not be captured (expired, canceled, or rejected). A new authorization is required before capture can be attempted again.',
  capture_uncertain:
    'A previous capture attempt for this booking has an uncertain outcome and requires manual review in Stripe before any further action.',
  no_active_authorization: 'No active authorization is available to capture for this reference.',
  assignment_not_confirmed:
    'Capture refused: the carrier assignment is not confirmed. Nothing was charged and the authorization is unchanged.',
  cancellation_requested:
    'Capture refused: this booking has a cancellation request. Nothing was charged.',
};

// 'captured' and 'already_captured' are not errors — the money is
// authorized-and-captured either way, which is the actually-desired end
// state. Everything else needs some other action (wait, re-authorize, or
// a human in Stripe) before it can be resolved.
const RESULT_HTTP_STATUS = {
  captured: 200,
  already_captured: 200,
  capture_in_progress: 409,
  capture_failed: 409,
  capture_uncertain: 409,
  no_active_authorization: 409,
  assignment_not_confirmed: 409,
  cancellation_requested: 409,
};

// After a certain capture failure: if Stripe confirms the hold itself was canceled or expired
// (e.g. a cancellation won a race with this capture), make the booking renewable again and set
// HubSpot to "Not Authorized". Best effort; never throws.
async function releaseIfHoldCanceled(stripe, paymentIntentId, referenceId) {
  try {
    const pi = await stripe.paymentIntents.retrieve(paymentIntentId);
    if (pi?.status === 'canceled') await releaseBookingAfterAuthorizationLoss(referenceId);
  } catch (err) {
    console.error(`Could not confirm hold status for ${referenceId} after a failed capture:`, err);
  }
}

function captureResponse(res, result, extra = {}) {
  return res.status(RESULT_HTTP_STATUS[result] || 500).json({ result, message: RESULT_MESSAGES[result], ...extra });
}

/**
 * POST /api/integrations/hubspot-capture-request
 *
 * Called by a HubSpot workflow when an authorized employee sets the
 * Payment Capture Request property to "Request Capture". HubSpot is
 * trusted for exactly two things here — that a capture was requested for
 * this reference, and optionally which ticket asked (validated against
 * the reference before ever being used — see resolveTicketId) — nothing
 * else: the PaymentIntent ID, the amount, and the authorization's
 * current status are always looked up server-side from
 * payment_authorizations, never accepted from this request body.
 *
 * Every response carries a `result` the Zap can branch on directly:
 * captured, already_captured, capture_in_progress, capture_failed,
 * capture_uncertain, no_active_authorization, invalid_request, or
 * server_error (see README/deployment notes for the full table).
 */
router.post('/hubspot-capture-request', requireCaptureWebhookSecret, async (req, res) => {
  const referenceId = safeUpper(req.body?.quote_number);
  const ticketId = req.body?.ticket_id ? String(req.body.ticket_id).trim() : null;

  if (!/^RA-\d{5,12}$/i.test(referenceId)) {
    // No valid reference to look anything up by, and nothing to validate
    // a supplied ticket id against — deliberately not attempting any
    // HubSpot write here (including the reset): a malformed request
    // means the Zap itself is misconfigured, and leaving the ticket at
    // "Request Capture" is an honest, visible signal of that, same
    // reasoning as the unexpected-error path below.
    return res.status(400).json({ result: 'invalid_request', message: 'quote_number is missing or not a valid RA reference.' });
  }

  try {
    // A cancellation request stops capture, even if HubSpot's posting filter already ran.
    // (Re-checked atomically by beginCaptureUnlessCanceled below.)
    if (await getCancellationRequest(referenceId)) {
      await finalizeCaptureOutcome(referenceId, { ticketId, result: 'cancellation_requested', error: RESULT_MESSAGES.cancellation_requested });
      return captureResponse(res, 'cancellation_requested');
    }

    // Payment is captured only after a Confirmed Carrier Assignment. Checked only when there is
    // an authorized hold to capture, so "already captured" / "in progress" answers are unchanged.
    // Refusing here touches neither Stripe nor the authorization.
    const latestBefore = await getLatestAuthorization(referenceId);
    if (latestBefore?.status === 'authorized') {
      const readiness = await checkCaptureReadiness(referenceId);
      if (!readiness.ready) {
        await finalizeCaptureOutcome(referenceId, { ticketId, result: 'assignment_not_confirmed', error: readiness.reason });
        return captureResponse(res, 'assignment_not_confirmed', { detail: readiness.reason });
      }
    }

    const { blocked, claimed } = await beginCaptureUnlessCanceled(referenceId);
    if (blocked) {
      await finalizeCaptureOutcome(referenceId, { ticketId, result: 'cancellation_requested', error: RESULT_MESSAGES.cancellation_requested });
      return captureResponse(res, 'cancellation_requested');
    }
    if (!claimed) {
      const latest = await getLatestAuthorization(referenceId);
      const result = STATUS_TO_RESULT[latest?.status] || 'no_active_authorization';

      const extra = {};
      if (result === 'already_captured' && latest) {
        extra.amountCents = latest.captured_amount_cents;
        extra.capturedAt = latest.captured_at;
      }

      await finalizeCaptureOutcome(referenceId, {
        ticketId,
        result,
        amountCents: extra.amountCents,
        capturedAt: extra.capturedAt,
        error: result === 'already_captured' ? null : RESULT_MESSAGES[result],
      });
      return captureResponse(res, result, extra);
    }

    const stripe = getStripeClient();
    const idempotencyKey = `capture_${claimed.id}`;

    let captureResult;
    try {
      captureResult = await stripe.paymentIntents.capture(
        claimed.stripe_payment_intent_id,
        { amount_to_capture: claimed.amount_cents },
        { idempotencyKey }
      );
    } catch (captureErr) {
      if (!isAmbiguousStripeError(captureErr)) {
        // A clear, certain rejection (e.g. the authorization already
        // expired or was canceled) — no ambiguity, no need to check again.
        const reason = captureErr.message || 'Stripe rejected the capture request.';
        await markCaptureFailed(claimed.id, reason);
        void recordJourneyEvent(referenceId, 'payment_failed', { detail: { stage: 'capture' }, dedupeSuffix: `capture:${claimed.id}` });
        await releaseIfHoldCanceled(stripe, claimed.stripe_payment_intent_id, referenceId);
        await finalizeCaptureOutcome(referenceId, { ticketId, result: 'capture_failed', error: reason });
        return captureResponse(res, 'capture_failed', { detail: reason });
      }

      // Ambiguous/timeout response — we genuinely don't know whether
      // Stripe applied the capture before the connection/response was
      // lost. Never assume either way: ask Stripe directly.
      let resolved;
      try {
        resolved = await stripe.paymentIntents.retrieve(claimed.stripe_payment_intent_id);
      } catch (retrieveErr) {
        const reason = `Capture response was ambiguous (${captureErr.message}) and the follow-up retrieve also failed (${retrieveErr.message}). Requires manual review in Stripe.`;
        await markCaptureUncertain(claimed.id, reason);
        await finalizeCaptureOutcome(referenceId, { ticketId, result: 'capture_uncertain', error: RESULT_MESSAGES.capture_uncertain });
        return captureResponse(res, 'capture_uncertain');
      }

      if (resolved.status === 'succeeded') {
        const capturedAt = new Date();
        const capturedAmountCents = resolved.amount_received ?? claimed.amount_cents;
        await markCaptured(claimed.id, { capturedAmountCents, capturedAt: capturedAt.toISOString() });
        void recordJourneyEvent(referenceId, 'payment_captured', { detail: { amount_cents: capturedAmountCents } });
        await finalizeCaptureOutcome(referenceId, { ticketId, result: 'captured', amountCents: capturedAmountCents, capturedAt });
        return captureResponse(res, 'captured', { amountCents: capturedAmountCents, capturedAt });
      }

      // Confirmed NOT captured. Per explicit requirement, this never
      // resets the row back to 'authorized' — a fresh authorization (a
      // new row) is what makes a retry possible, not an automatic reset
      // of this one.
      const reason = `Capture attempt was ambiguous (${captureErr.message}); retrieve confirmed it was not captured (PaymentIntent status "${resolved.status}").`;
      await markCaptureFailed(claimed.id, reason);
      void recordJourneyEvent(referenceId, 'payment_failed', { detail: { stage: 'capture' }, dedupeSuffix: `capture:${claimed.id}` });
      if (resolved.status === 'canceled') await releaseBookingAfterAuthorizationLoss(referenceId);
      await finalizeCaptureOutcome(referenceId, { ticketId, result: 'capture_failed', error: 'Capture did not go through. Contact support before retrying.' });
      return captureResponse(res, 'capture_failed', { detail: reason });
    }

    if (captureResult.status === 'succeeded') {
      const capturedAt = new Date();
      const capturedAmountCents = captureResult.amount_received ?? claimed.amount_cents;
      await markCaptured(claimed.id, { capturedAmountCents, capturedAt: capturedAt.toISOString() });
      void recordJourneyEvent(referenceId, 'payment_captured', { detail: { amount_cents: capturedAmountCents } });
      await finalizeCaptureOutcome(referenceId, { ticketId, result: 'captured', amountCents: capturedAmountCents, capturedAt });
      return captureResponse(res, 'captured', { amountCents: capturedAmountCents, capturedAt });
    }

    // capture() returned without throwing, but with a status other than
    // 'succeeded' — not expected, but handled conservatively as
    // uncertain rather than assumed failed, since no error was actually
    // raised.
    const reason = `Capture call returned without error but PaymentIntent status is "${captureResult.status}", not "succeeded". Requires manual review.`;
    await markCaptureUncertain(claimed.id, reason);
    await finalizeCaptureOutcome(referenceId, { ticketId, result: 'capture_uncertain', error: RESULT_MESSAGES.capture_uncertain });
    return captureResponse(res, 'capture_uncertain');
  } catch (err) {
    // A genuinely unexpected failure — deliberately does NOT call
    // finalizeCaptureOutcome: Payment Capture Request is left as
    // "Request Capture" rather than reset, so the stuck state itself is
    // a visible signal that this needs human attention, instead of
    // silently clearing it over an error nobody classified.
    console.error(`HubSpot capture request error for ${referenceId}:`, err);
    return res.status(500).json({ result: 'server_error', message: 'Unable to process capture request.' });
  }
});

/**
 * POST /api/integrations/hubspot-cancellation-request
 *
 * Called by Zapier when staff set the ticket's Cancellation Request to "Cancel" (and, optionally,
 * again when a listing removal or posting change should re-check the cancellation). The request
 * body is only a pointer: quote_number (required) and ticket_id (optional, from the trigger).
 * Everything acted on — the ticket's current Cancellation Request, its Quote Number, the
 * authorization rows and the PaymentIntent — is read server-side (HubSpot, Supabase, Stripe).
 * Safe to repeat: see utils/cancellationFlow.js.
 *
 * Responses carry `result`, `nextAction` ('none' | 'retry_later' | 'staff_task') and a
 * staff-readable `message` (plus payment/listing/carrier results once processed).
 * 200 = authenticated, handled business outcome (completed, action_required, retry_later, or a
 * request staff must correct); 400 = malformed request; 401 = bad secret; 5xx = infrastructure
 * or configuration failure (replaying is safe; no payment action is ever repeated).
 * See CANCELLATION_SETUP.md for the result-to-action table.
 */
router.post('/hubspot-cancellation-request', requireCancellationWebhookSecret, async (req, res) => {
  const referenceId = safeUpper(req.body?.quote_number);
  const rawTicketId = req.body?.ticket_id;
  const ticketId = rawTicketId === undefined || rawTicketId === null || rawTicketId === '' ? null : String(rawTicketId).trim();

  if (!isValidReferenceId(referenceId)) {
    return res.status(400).json({ result: 'invalid_request', message: 'quote_number is missing or not a valid RA reference. Nothing was changed.' });
  }
  if (ticketId !== null && !/^\d{1,20}$/.test(ticketId)) {
    return res.status(400).json({ result: 'invalid_request', message: 'ticket_id must be a HubSpot ticket id. Nothing was changed.' });
  }

  try {
    const { httpStatus, body } = await processCancellationRequest({ referenceId, ticketId });
    // Journey analytics: once per quote, when the cancellation is completed.
    if (httpStatus === 200 && body?.cancellationStatus === 'completed') void recordJourneyEvent(referenceId, 'booking_canceled');
    return res.status(httpStatus).json(body);
  } catch (err) {
    console.error(`HubSpot cancellation request error for ${referenceId}:`, err);
    return res.status(500).json({
      result: 'server_error',
      message: 'The cancellation could not be processed. Retrying the Zap run is safe; if this repeats, contact the developer.',
    });
  }
});

// Pure, exported for direct unit testing — no Supabase/HubSpot call in any
// of the three.
export function isValidReferenceId(referenceId) {
  return /^RA-\d{5,12}$/i.test(String(referenceId || ''));
}

export function isValidTrackingStatus(status) {
  return ALLOWED_STATUSES.includes(String(status || ''));
}

/**
 * POST /api/integrations/hubspot-tracking-status
 *
 * The verified Zapier trigger for this property (a polling "New Ticket
 * Property Change" trigger) exposes only Quote Number and Website
 * Tracking Status — no property-specific change timestamp at all, and
 * a composite Zap/polling id is not a timestamp and is never treated
 * as one. So this endpoint never trusts the trigger's own payload for
 * either the status value or when it changed — it treats the POST as
 * nothing more than "go check this ticket," then calls HubSpot's own
 * property-history API directly (getLatestTrackingStatusFromHubspot)
 * for the authoritative current value and its real change timestamp.
 * If that lookup fails for any reason, this fails visibly (502) —
 * never applies anything without a timestamp it can actually trust.
 *
 * Applies the result to whichever of quotes/shipments currently
 * represents the reference — shipments once booked, quotes before
 * that — via a single Postgres function, apply_website_tracking_status
 * (see tracking_bridge_setup.sql), not separate Node-level calls. That
 * matters for a specific, verified reason: a per-table atomic UPDATE
 * alone does not prevent an update landing on the quote in the window
 * between "no shipment found yet" and a concurrent
 * convert_quote_to_shipment call creating one. Both functions take a
 * transaction-scoped advisory lock keyed on the reference id — verified
 * against an isolated local Postgres database, against the actual
 * patched convert_quote_to_shipment, not a stand-in; see this round's
 * report for the exact results. Never calls convert_quote_to_shipment
 * itself — booking stays a separate, staff-triggered action.
 */
router.post('/hubspot-tracking-status', requireTrackingWebhookSecret, async (req, res) => {
  try {
    const referenceId = safeUpper(req.body?.quote_number);
    if (!isValidReferenceId(referenceId)) {
      return res.status(400).json({ error: 'quote_number is missing or not a valid RA reference.' });
    }

    const ticketId = req.body?.ticket_id ? String(req.body.ticket_id).trim() : null;

    let resolvedTicketId;
    try {
      resolvedTicketId = await resolveTicketId(referenceId, ticketId, 'Website Tracking Status sync');
    } catch (err) {
      console.error(`Could not resolve a HubSpot ticket for ${referenceId}:`, err);
      return res.status(502).json({ error: 'Could not resolve the HubSpot ticket for this reference.' });
    }
    if (!resolvedTicketId) {
      return res.status(404).json({ error: 'No HubSpot ticket found for that reference.' });
    }

    let latest;
    try {
      latest = await getLatestTrackingStatusFromHubspot(resolvedTicketId);
    } catch (err) {
      console.error(`HubSpot property-history lookup failed for ${referenceId} (ticket ${resolvedTicketId}):`, err);
      return res.status(502).json({ error: 'Could not confirm the tracking status change from HubSpot.' });
    }

    if (!isValidTrackingStatus(latest.value)) {
      return res.status(400).json({
        error: `HubSpot's current website_tracking_status ("${latest.value}") is not recognized. Allowed: ${ALLOWED_STATUSES.join(', ')}`,
      });
    }

    const { data, error } = await supabase.rpc('apply_website_tracking_status', {
      p_reference_id: referenceId,
      p_status: latest.value,
      p_property_changed_at: latest.changedAt,
    });
    if (error) throw error;

    const result = Array.isArray(data) ? data[0] : data;
    if (!result || result.target === 'not_found') {
      return res.status(404).json({ error: 'No quote or shipment found for that reference.' });
    }
    if (!result.applied) {
      // A genuinely stale/duplicate delivery — the WHERE guard rejected
      // it outright, nothing was written, no notification either.
      return res.status(200).json({ ok: true, applied: false, statusChanged: false, reason: 'stale_or_duplicate', target: result.target });
    }

    // Applied (not stale) and status_changed are two different
    // questions now: a newer HubSpot timestamp for the SAME status
    // still applies (website_tracking_status_at advances, so future
    // out-of-order events keep comparing against an accurate
    // watermark), but must never send a duplicate "nothing changed"
    // email. Only notify when the value itself actually changed.
    if (result.status_changed) {
      // Fetch the contact info needed for the email from whichever
      // table the RPC actually applied to. Never blocks or retries the
      // already-applied write over a failure here.
      try {
        // shipments has no first_name/last_name of its own — only
        // quotes does — so the select is per-table rather than a
        // single column list that would error against whichever table
        // doesn't have first_name.
        const isShipment = result.target === 'shipment';
        const { data: contact, error: contactErr } = await supabase
          .from(isShipment ? 'shipments' : 'quotes')
          .select(isShipment ? 'customer_name, customer_email' : 'first_name, customer_name, customer_email')
          .eq('reference_id', referenceId)
          .maybeSingle();
        if (contactErr) throw contactErr;
        if (contact) {
          await notifyShipmentStatusChange({
            referenceId,
            status: latest.value,
            customerEmail: contact.customer_email,
            customerName: contact.customer_name,
            customerFirstName: contact.first_name,
          });
        } else {
          console.error(`Tracking status changed for ${referenceId} but no contact row found on ${result.target} — skipping notification.`);
        }
      } catch (err) {
        console.error(`Failed to look up contact info for notification after tracking update on ${referenceId}:`, err);
      }
    }

    return res.status(200).json({ ok: true, applied: true, statusChanged: !!result.status_changed, target: result.target });
  } catch (err) {
    console.error('HubSpot tracking-status sync error', err);
    return res.status(500).json({ error: 'Unable to process tracking status update.' });
  }
});

function safe(s) {
  return String(s ?? '').trim();
}
function safeUpper(s) {
  return safe(s).toUpperCase();
}

export default router;
