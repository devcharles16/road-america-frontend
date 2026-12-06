// Booking cancellation requested in HubSpot (Cancellation Request = Cancel).
//
// Order of work, per request (safe to repeat; see the README section in the PR):
//   1. Confirm the request against HubSpot itself: the ticket's own Quote Number must match the
//      reference, and its Cancellation Request must currently be the "Cancel" option.
//   2. Record the cancellation (booking_cancellations). From here on no capture can claim the
//      hold and no new checkout can start (shared advisory lock with the capture claim).
//   3. Payment: release any uncaptured hold (cancellationPayment.js). A final result from an
//      earlier run is reused, so a retry never repeats a financial action.
//   4. Central Dispatch / carrier: assessed from HubSpot and the tracking status only. Nothing is
//      removed or canceled in Central Dispatch by this code.
//   5. HubSpot: write the result for staff; move the ticket to Customer Canceled only when the
//      payment is settled AND no listing, posting or carrier assignment is outstanding.
import supabase from '../supabaseClient.js';
import { getStripeClient } from './stripeClient.js';
import { CONFIRMED_ASSIGNMENT_STATUSES, getCurrentTrackingStatus } from './bookingTerms.js';
import { recordCancellationRequest, saveCancellationProgress } from './bookingCancellations.js';
import { releasePaymentForCancellation, PAYMENT_FINAL, PAYMENT_SETTLED, PAYMENT_RETRYABLE } from './cancellationPayment.js';
import {
  getCancellationConfig,
  getTicketForCancellation,
  getTicketOptionValueByLabel,
  findUniqueTicketIdForReference,
  writeCancellationOutcome,
} from './hubspotTickets.js';

const LISTING_SETTLED = new Set(['no_listing', 'listing_removed']);
const HOLD_GONE = new Set(['hold_released', 'already_released', 'hold_expired']);

const money = (cents) => (cents == null ? 'an unknown amount' : `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const blank = (v) => v == null || String(v).trim() === '';

/**
 * Central Dispatch / carrier state for a cancellation. Pure.
 * Returns { outcome, detail } with outcome one of:
 *   no_listing, listing_removed                 settled
 *   carrier_cancellation_required               a carrier is assigned (not automated)
 *   listing_removal_required                    a Listing ID exists and removal is not confirmed
 *   posting_unresolved                          a posting may be in progress
 *   listing_state_unknown                       the needed HubSpot properties are not configured
 */
export function assessListingState(properties, config, trackingStatus) {
  if (CONFIRMED_ASSIGNMENT_STATUSES.includes(trackingStatus)) {
    return { outcome: 'carrier_cancellation_required', detail: `Website Tracking Status is "${trackingStatus}".` };
  }
  if (!config.listingIdProperty || !config.postingStatusProperty) {
    return { outcome: 'listing_state_unknown', detail: 'The Listing ID and posting status properties are not configured on the server.' };
  }
  const postingValue = properties[config.postingStatusProperty];
  if (!blank(postingValue) && !config.postingIdleValues.includes(String(postingValue).trim())) {
    return { outcome: 'posting_unresolved', detail: `Central Dispatch posting status is "${postingValue}".` };
  }
  const listingId = properties[config.listingIdProperty];
  if (blank(listingId)) return { outcome: 'no_listing', detail: 'No Central Dispatch Listing ID.' };
  const removed = config.listingRemovedProperty && String(properties[config.listingRemovedProperty]).toLowerCase() === 'true';
  return removed
    ? { outcome: 'listing_removed', detail: `Listing ${listingId} confirmed removed by staff.`, listingId: String(listingId) }
    : {
        outcome: 'listing_removal_required',
        detail: `Central Dispatch listing ${listingId} is still recorded.`,
        listingId: String(listingId),
        removalConfirmable: !!config.listingRemovedProperty,
      };
}

function paymentSentence(p) {
  switch (p.outcome) {
    case 'hold_released': return `The card hold of ${money(p.amountCents)} was released. The customer was not charged.`;
    case 'already_released': return 'The card hold had already been released. The customer was not charged.';
    case 'hold_expired': return 'The card hold had already expired. The customer was not charged.';
    case 'checkout_closed': return "The customer's unfinished checkout was closed. No card hold was placed.";
    case 'no_payment': return 'No payment was ever authorized for this booking.';
    case 'refund_review_required':
      return `The card was already charged ${money(p.capturedAmountCents)}. Nothing was refunded automatically. A manager must decide whether a refund is due and issue it in Stripe.`;
    case 'capture_in_progress': return 'A charge was being processed when the cancellation arrived. The system will check again shortly; if the charge went through, a refund review will be required.';
    case 'release_uncertain': return 'Stripe did not confirm that the card hold was released. The system will check again automatically.';
    case 'payment_data_missing': return `Payment records are incomplete (${p.detail}). Do not close this ticket; ask a manager to check Stripe for this reference.`;
    case 'payment_review_required': return `${p.detail} A manager must check this payment in Stripe before anything else is done.`;
    default: return 'The payment result is unknown. Ask a manager to check Stripe.';
  }
}

function listingSentence(l) {
  switch (l.outcome) {
    case 'no_listing': return 'No Central Dispatch listing exists.';
    case 'listing_removed': return 'The Central Dispatch listing was confirmed removed.';
    case 'carrier_cancellation_required':
      return 'A carrier is assigned to this shipment. Cancel the carrier assignment in Central Dispatch and remove the listing; this is not automated yet.';
    case 'listing_removal_required':
      return l.removalConfirmable
        ? `Central Dispatch listing ${l.listingId} is still active. Remove it in Central Dispatch, then tick "CD Listing Removed" on this ticket; the system will then finish the cancellation. Do not clear the Listing ID.`
        : `Central Dispatch listing ${l.listingId} is still active. Remove it in Central Dispatch, then move the ticket to Customer Canceled. Do not clear the Listing ID.`;
    case 'posting_unresolved':
      return `A Central Dispatch posting may still be in progress (${l.detail.replace(/\.$/, '')}). Wait for it to finish; the cancellation will be re-checked when it does.`;
    default: return 'The Central Dispatch status could not be checked automatically. Confirm in Central Dispatch that there is no listing or carrier for this shipment, then move the ticket to Customer Canceled.';
  }
}

/** Overall result for staff and Zapier. Pure. */
export function buildCancellationOutcome(payment, listing, { stageConfigured }) {
  const paymentSettled = PAYMENT_SETTLED.has(payment.outcome);
  const listingSettled = LISTING_SETTLED.has(listing.outcome);
  const readyToClose = paymentSettled && listingSettled;
  const retryable = PAYMENT_RETRYABLE.has(payment.outcome);

  let cancellationStatus;
  let lead;
  if (readyToClose && stageConfigured) {
    cancellationStatus = 'completed';
    lead = 'Cancellation complete. The ticket was moved to Customer Canceled.';
  } else if (readyToClose) {
    cancellationStatus = 'action_required';
    lead = 'Payment and listing checks are done. Move the ticket to Customer Canceled (the automatic stage move is not configured).';
  } else if (retryable && listingSettled) {
    cancellationStatus = 'in_progress';
    lead = 'Cancellation is in progress.';
  } else {
    cancellationStatus = 'action_required';
    lead = 'Cancellation needs attention before it can be completed.';
  }

  return {
    cancellationStatus,
    readyToClose,
    retryable,
    message: [lead, paymentSentence(payment), listingSentence(listing)].join(' '),
    cardHoldStatus: HOLD_GONE.has(payment.outcome) ? 'Not Authorized' : null,
  };
}

function reply(httpStatus, body) {
  return { httpStatus, body };
}

/**
 * Handles one cancellation request from the HubSpot -> Zapier trigger.
 * Returns { httpStatus, body } for the route to send.
 */
export async function processCancellationRequest({ referenceId, ticketId }) {
  const config = getCancellationConfig();
  if (!config.requestProperty) {
    return reply(500, { result: 'not_configured', message: 'HUBSPOT_CANCELLATION_REQUEST_PROPERTY is not set on the server. Nothing was changed.' });
  }

  // 1. Confirm the request against HubSpot itself.
  let ticket;
  let cancelValue;
  try {
    const id = ticketId || (await findUniqueTicketIdForReference(referenceId));
    if (!id) return reply(404, { result: 'ticket_not_found', message: `No single HubSpot ticket has Quote Number ${referenceId}. Nothing was changed.` });
    ticket = await getTicketForCancellation(id, config);
    cancelValue = await getTicketOptionValueByLabel(config.requestProperty, config.cancelLabel);
  } catch (err) {
    console.error(`Cancellation ${referenceId}: HubSpot check failed:`, err.message);
    return reply(502, { result: 'hubspot_unavailable', message: 'HubSpot could not be read to confirm the cancellation request. Nothing was changed. Retry the Zap run.' });
  }
  const ticketRef = String(ticket.properties.quote_number || '').trim().toUpperCase();
  if (ticketRef !== referenceId) {
    return reply(409, { result: 'ticket_reference_mismatch', message: `HubSpot ticket ${ticket.id} has Quote Number "${ticketRef || 'blank'}", not ${referenceId}. Nothing was changed.` });
  }
  if (ticket.properties[config.requestProperty] !== cancelValue) {
    return reply(409, { result: 'cancellation_not_requested', message: `Cancellation Request on ticket ${ticket.id} is not "${config.cancelLabel}". Nothing was changed.` });
  }

  const { data: quote, error: quoteErr } = await supabase.from('quotes').select('reference_id').eq('reference_id', referenceId).maybeSingle();
  if (quoteErr) throw quoteErr;
  if (!quote) return reply(404, { result: 'reference_not_found', message: `No quote ${referenceId} exists in the booking system. Nothing was changed.` });

  // 2. Record the cancellation: blocks capture and new checkouts from now on.
  const record = await recordCancellationRequest(referenceId, ticket.id);

  // 3. Payment.
  let payment;
  if (record?.payment_outcome && PAYMENT_FINAL.has(record.payment_outcome)) {
    payment = safeParse(record.payment_detail) || { outcome: record.payment_outcome, detail: '' };
    payment.outcome = record.payment_outcome;
  } else {
    payment = await releasePaymentForCancellation(referenceId, {
      stripe: getStripeClient(),
      hubspotHoldStatus: ticket.properties.customer_card_hold_status,
    });
    try {
      await saveCancellationProgress(referenceId, {
        payment_outcome: payment.outcome,
        payment_detail: JSON.stringify(payment),
        payment_authorization_id: payment.authorizationId ?? null,
        payment_resolved_at: PAYMENT_FINAL.has(payment.outcome) ? new Date().toISOString() : null,
      });
    } catch (err) {
      // payment_authorizations already holds the confirmed state; a retry re-derives it from
      // there (and from Stripe reads) without repeating the release.
      console.error(`Cancellation ${referenceId}: could not save payment progress:`, err.message);
    }
  }

  // 4. Central Dispatch / carrier (read-only).
  const listing = assessListingState(ticket.properties, config, await getCurrentTrackingStatus(referenceId));

  // 5. HubSpot.
  const outcome = buildCancellationOutcome(payment, listing, { stageConfigured: !!config.customerCanceledStageId });
  const moveToStageId = outcome.readyToClose ? config.customerCanceledStageId : null;
  const written = await writeCancellationOutcome(ticket.id, referenceId, {
    cancellationStatus: outcome.cancellationStatus,
    message: outcome.message,
    cardHoldStatus: outcome.cardHoldStatus,
    moveToStageId,
  });
  const ticketMoved = !!(moveToStageId && written.stageMoved);
  const hubspotOk = written.propertiesWritten && (!moveToStageId || written.stageMoved);
  const cancellationStatus = outcome.cancellationStatus === 'completed' && !ticketMoved ? 'action_required' : outcome.cancellationStatus;

  try {
    await saveCancellationProgress(referenceId, {
      listing_outcome: listing.outcome,
      cancellation_status: cancellationStatus,
      completed_at: cancellationStatus === 'completed' ? new Date().toISOString() : null,
      hubspot_synced_at: hubspotOk ? new Date().toISOString() : null,
      last_error: hubspotOk ? null : 'HubSpot update failed; retry the Zap run.',
    });
  } catch (err) {
    console.error(`Cancellation ${referenceId}: could not save progress:`, err.message);
  }

  const body = {
    result: !hubspotOk
      ? 'hubspot_sync_failed'
      : cancellationStatus === 'completed'
        ? 'cancellation_completed'
        : outcome.retryable ? 'retry_later' : 'action_required',
    referenceId,
    ticketId: ticket.id,
    cancellationStatus,
    paymentResult: payment.outcome,
    listingResult: listing.outcome,
    holdReleased: HOLD_GONE.has(payment.outcome),
    refundReviewRequired: payment.outcome === 'refund_review_required',
    ticketMovedToCustomerCanceled: ticketMoved,
    message: hubspotOk
      ? outcome.message
      : `${outcome.message} HubSpot could not be updated with this result; retrying the Zap run will update it without repeating any payment action.`,
  };
  const httpStatus = !hubspotOk ? 502 : outcome.retryable ? 409 : 200;
  return reply(httpStatus, body);
}

function safeParse(s) {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}
