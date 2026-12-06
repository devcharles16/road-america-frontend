// Booking cancellation requested in HubSpot (Cancellation Request = Cancel).
//
// Order of work, per request (safe to repeat; see CANCELLATION_SETUP.md):
//   1. Confirm the request against HubSpot itself: the ticket's own Quote Number must match the
//      reference, and its Cancellation Request must currently be the "Cancel" option.
//   2. Record the cancellation (booking_cancellations). From here on no capture can claim the
//      hold and no new checkout can start (shared advisory lock with the capture claim).
//   3. Payment: release any uncaptured hold (cancellationPayment.js). A final result from an
//      earlier run is reused, so a retry never repeats a financial action.
//   4. Central Dispatch posting/listing and carrier assignment: assessed from the ticket as read
//      from HubSpot on THIS request (plus the mirrored tracking status). Nothing is removed or
//      canceled in Central Dispatch by this code. Missing configuration or any unknown/conflicting
//      value fails closed (no automatic completion).
//   5. Before moving the ticket to Customer Canceled, the ticket is read again and everything in
//      step 4 (and the request itself, and the current stage) is re-checked. This narrows the
//      window for a concurrent HubSpot/Zapier change but is NOT an atomic lock: a change made
//      after this final read (e.g. a posting Zap that was already running) is not prevented.
//
// HTTP contract: authenticated, handled business outcomes return 200 with `result` and
// `nextAction` ('none' | 'retry_later' | 'staff_task'). 400 = malformed request, 401 = bad secret,
// 5xx = infrastructure/configuration failure (safe to replay; nothing is repeated).
import supabase from '../supabaseClient.js';
import { getStripeClient } from './stripeClient.js';
import { CONFIRMED_ASSIGNMENT_STATUSES, getCurrentTrackingStatus } from './bookingTerms.js';
import { recordCancellationRequest, saveCancellationProgress, getCancellationRequest } from './bookingCancellations.js';
import { releasePaymentForCancellation, PAYMENT_FINAL, PAYMENT_SETTLED, PAYMENT_RETRYABLE } from './cancellationPayment.js';
import {
  getCancellationConfig,
  getTicketForCancellation,
  getTicketOptionValueByLabel,
  findUniqueTicketIdForReference,
  writeCancellationOutcome,
} from './hubspotTickets.js';

const HOLD_GONE = new Set(['hold_released', 'already_released', 'hold_expired']);

const money = (cents) => (cents == null ? 'an unknown amount' : `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const blank = (v) => v == null || String(v).trim() === '';
const str = (v) => (v == null ? '' : String(v).trim());

/**
 * Central Dispatch posting / listing state. Pure. Outcomes:
 *   no_listing                no Listing ID AND posting status is an explicitly configured
 *                             "Not Posted" value (the only settled case)
 *   listing_removal_required  a Listing ID is recorded (removal is not automated yet)
 *   posting_unresolved        no Listing ID and the posting status is blank, Posting, Posted,
 *                             Failed or unknown: a listing may exist without a saved ID
 *   listing_state_unknown     required properties are not configured
 * "Not Posted" does not prove that no posting request is already running; see file header.
 */
export function assessListingState(properties, config) {
  if (!config.listingIdProperty || !config.postingStatusProperty || !config.postingNeverPostedValues?.length) {
    return { outcome: 'listing_state_unknown', detail: 'Listing ID, posting status or "Not Posted" value is not configured on the server.' };
  }
  const listingId = str(properties[config.listingIdProperty]);
  const posting = str(properties[config.postingStatusProperty]);
  if (listingId) {
    return { outcome: 'listing_removal_required', detail: `Central Dispatch listing ${listingId} is recorded.`, listingId };
  }
  if (posting && config.postingNeverPostedValues.includes(posting)) {
    return { outcome: 'no_listing', detail: 'Posting status is Not Posted and no Listing ID is recorded.' };
  }
  return {
    outcome: 'posting_unresolved',
    detail: posting ? `Posting status is "${posting}" but no Listing ID is recorded.` : 'Posting status is blank and no Listing ID is recorded.',
    postingStatus: posting || null,
  };
}

function interpretCarrierField(field, value) {
  const v = str(value);
  if (!v) return field.blank === 'not_assigned' ? 'not_assigned' : 'unknown';
  if (field.type === 'boolean') {
    if (v.toLowerCase() === 'true') return 'assigned';
    if (v.toLowerCase() === 'false') return 'not_assigned';
    return 'unknown';
  }
  if (field.type === 'enumeration') {
    if (field.assigned.includes(v)) return 'assigned';
    if (field.notAssigned.includes(v)) return 'not_assigned';
    return 'unknown';
  }
  return 'assigned'; // text: a non-blank carrier name/id means a carrier is recorded
}

/**
 * Carrier assignment. Pure. Sources: the ticket stage (when both stage lists are configured), each
 * configured assignment field (interpreted by type), and the mirrored Website Tracking Status.
 * Outcomes: carrier_not_assigned (every configured source says not assigned, none unknown),
 * carrier_cancellation_required (any source says assigned, including conflicts), or
 * carrier_state_unknown (no source configured, a configured source is unknown, or bad config).
 */
export function assessCarrierState(properties, config, trackingStatus) {
  const findings = [];
  if (config.carrierAssignmentFieldsError) {
    return { outcome: 'carrier_state_unknown', detail: config.carrierAssignmentFieldsError, findings };
  }

  const stageConfigured = config.preAssignmentStageIds?.length && config.carrierAssignedStageIds?.length;
  if (stageConfigured) {
    const stage = str(properties.hs_pipeline_stage);
    let state = 'unknown';
    if (config.carrierAssignedStageIds.includes(stage)) state = 'assigned';
    else if (config.preAssignmentStageIds.includes(stage)) state = 'not_assigned';
    findings.push({ source: 'stage', value: stage || null, state });
  }
  for (const field of config.carrierAssignmentFields || []) {
    findings.push({ source: field.property, value: str(properties[field.property]) || null, state: interpretCarrierField(field, properties[field.property]) });
  }
  if (CONFIRMED_ASSIGNMENT_STATUSES.includes(trackingStatus)) {
    findings.push({ source: 'website_tracking_status', value: trackingStatus, state: 'assigned' });
  }

  const configured = findings.filter((f) => f.source !== 'website_tracking_status');
  const describe = (f) => `${f.source}=${f.value ?? 'blank'} (${f.state})`;
  if (findings.some((f) => f.state === 'assigned')) {
    const conflict = findings.some((f) => f.state === 'not_assigned');
    return {
      outcome: 'carrier_cancellation_required',
      detail: `${conflict ? 'Conflicting carrier signals; treated as assigned: ' : 'Carrier assigned: '}${findings.map(describe).join(', ')}.`,
      findings,
    };
  }
  if (configured.length === 0) {
    return { outcome: 'carrier_state_unknown', detail: 'No carrier-assignment source (stage ids or assignment fields) is configured on the server.', findings };
  }
  const unknown = configured.filter((f) => f.state === 'unknown');
  if (unknown.length) {
    return { outcome: 'carrier_state_unknown', detail: `Carrier assignment could not be confirmed: ${unknown.map(describe).join(', ')}.`, findings };
  }
  return { outcome: 'carrier_not_assigned', detail: 'No carrier is assigned.', findings };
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
    case 'release_uncertain': return 'Stripe did not confirm that the card hold was released. The system will check again.';
    case 'payment_data_missing': return `Payment records are incomplete (${p.detail}). Do not close this ticket; ask a manager to check Stripe for this reference.`;
    case 'payment_review_required': return `${p.detail} A manager must check this payment in Stripe before anything else is done.`;
    default: return 'The payment result is unknown. Ask a manager to check Stripe.';
  }
}

function listingSentence(l) {
  switch (l.outcome) {
    case 'no_listing': return 'No Central Dispatch listing was posted.';
    case 'listing_removal_required':
      return `Central Dispatch listing ${l.listingId} must be removed in Central Dispatch (automatic removal is not available yet). Do not clear the Listing ID.`;
    case 'posting_unresolved':
      return `${l.detail} A listing may exist in Central Dispatch without a saved ID; check Central Dispatch before closing this ticket.`;
    default: return 'The Central Dispatch posting state could not be checked automatically; check Central Dispatch before closing this ticket.';
  }
}

function carrierSentence(c) {
  switch (c.outcome) {
    case 'carrier_not_assigned': return '';
    case 'carrier_cancellation_required': return `A carrier appears to be assigned (${c.detail.replace(/\.$/, '')}). Carrier cancellation is not automated; handle it in Central Dispatch.`;
    default: return `${c.detail} Confirm the carrier state before closing this ticket.`;
  }
}

/** Overall result for staff and Zapier. Pure. */
export function buildCancellationOutcome(payment, listing, carrier, { stageConfigured }) {
  const paymentSettled = PAYMENT_SETTLED.has(payment.outcome);
  const readyToClose = paymentSettled && listing.outcome === 'no_listing' && carrier.outcome === 'carrier_not_assigned';
  const retryable = PAYMENT_RETRYABLE.has(payment.outcome);
  const othersSettled = listing.outcome === 'no_listing' && carrier.outcome === 'carrier_not_assigned';

  let cancellationStatus;
  let lead;
  if (readyToClose && stageConfigured) {
    cancellationStatus = 'completed';
    lead = 'Cancellation complete. The ticket was moved to Customer Canceled.';
  } else if (readyToClose) {
    cancellationStatus = 'action_required';
    lead = 'Payment, listing and carrier checks are done, but the automatic stage move is not configured; move the ticket to Customer Canceled.';
  } else if (retryable && othersSettled) {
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
    message: [lead, paymentSentence(payment), listingSentence(listing), carrierSentence(carrier)].filter(Boolean).join(' '),
    cardHoldStatus: HOLD_GONE.has(payment.outcome) ? 'Not Authorized' : null,
  };
}

function handled(result, nextAction, body) {
  return { httpStatus: 200, body: { result, nextAction, ...body } };
}
function infra(httpStatus, result, body) {
  return { httpStatus, body: { result, nextAction: 'retry_later', ...body } };
}

/**
 * Handles one cancellation request from the HubSpot -> Zapier trigger.
 * Returns { httpStatus, body } for the route to send.
 */
export async function processCancellationRequest({ referenceId, ticketId }) {
  const config = getCancellationConfig();
  if (!config.requestProperty) {
    return infra(500, 'not_configured', { message: 'HUBSPOT_CANCELLATION_REQUEST_PROPERTY is not set on the server. Nothing was changed.' });
  }

  // 1. Confirm the request against HubSpot itself.
  let ticket;
  let cancelValue;
  try {
    const id = ticketId || (await findUniqueTicketIdForReference(referenceId));
    if (!id) {
      return handled('ticket_not_found', 'staff_task', { referenceId, message: `No single HubSpot ticket has Quote Number ${referenceId}. Nothing was changed.` });
    }
    ticket = await getTicketForCancellation(id, config);
    cancelValue = await getTicketOptionValueByLabel(config.requestProperty, config.cancelLabel);
  } catch (err) {
    console.error(`Cancellation ${referenceId}: HubSpot check failed:`, err.message);
    return infra(502, 'hubspot_unavailable', { referenceId, message: 'HubSpot could not be read to confirm the cancellation request. Nothing was changed.' });
  }
  const ticketRef = str(ticket.properties.quote_number).toUpperCase();
  if (ticketRef !== referenceId) {
    return handled('ticket_reference_mismatch', 'staff_task', {
      referenceId, ticketId: ticket.id,
      message: `HubSpot ticket ${ticket.id} has Quote Number "${ticketRef || 'blank'}", not ${referenceId}. Nothing was changed; correct the Quote Number or the Zap mapping.`,
    });
  }
  if (ticket.properties[config.requestProperty] !== cancelValue) {
    const existing = await getCancellationRequest(referenceId);
    return handled('cancellation_not_requested', existing ? 'staff_task' : 'none', {
      referenceId, ticketId: ticket.id,
      message: existing
        ? `Cancellation Request on ticket ${ticket.id} is no longer "${config.cancelLabel}", but this booking was already recorded as canceled (capture and new payments stay blocked). Nothing else was changed; a manager must decide how to proceed.`
        : `Cancellation Request on ticket ${ticket.id} is not "${config.cancelLabel}". Nothing was changed.`,
    });
  }

  const { data: quote, error: quoteErr } = await supabase.from('quotes').select('reference_id').eq('reference_id', referenceId).maybeSingle();
  if (quoteErr) throw quoteErr;
  if (!quote) {
    return handled('reference_not_found', 'staff_task', { referenceId, ticketId: ticket.id, message: `No quote ${referenceId} exists in the booking system. Nothing was changed.` });
  }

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

  const common = { referenceId, ticketId: ticket.id, paymentResult: payment.outcome, holdReleased: HOLD_GONE.has(payment.outcome), refundReviewRequired: payment.outcome === 'refund_review_required' };

  // Already completed by this system on an earlier request: nothing to move again.
  if (record?.cancellation_status === 'completed' && config.customerCanceledStageId && str(ticket.properties.hs_pipeline_stage) === config.customerCanceledStageId) {
    return handled('cancellation_completed', 'none', {
      ...common, cancellationStatus: 'completed', listingResult: record.listing_outcome, carrierResult: 'carrier_not_assigned',
      ticketMovedToCustomerCanceled: true, message: 'Cancellation was already completed; nothing further was changed.',
    });
  }

  // 4. Posting/listing and carrier, from the ticket as read on this request.
  let listing = assessListingState(ticket.properties, config);
  let carrier = assessCarrierState(ticket.properties, config, await getCurrentTrackingStatus(referenceId));
  let outcome = buildCancellationOutcome(payment, listing, carrier, { stageConfigured: !!config.customerCanceledStageId });
  let finalCheckNote = null;

  // 5. Final read immediately before moving the ticket (narrows, does not close, the race).
  if (outcome.readyToClose && config.customerCanceledStageId) {
    let fresh;
    try {
      fresh = await getTicketForCancellation(ticket.id, config);
    } catch (err) {
      console.error(`Cancellation ${referenceId}: final HubSpot read failed:`, err.message);
      return infra(502, 'hubspot_unavailable', {
        ...common, cancellationStatus: 'in_progress',
        message: `${paymentSentence(payment)} HubSpot could not be re-read before closing the ticket, so it was not moved. Retrying is safe and repeats no payment action.`,
      });
    }
    listing = assessListingState(fresh.properties, config);
    carrier = assessCarrierState(fresh.properties, config, await getCurrentTrackingStatus(referenceId));
    outcome = buildCancellationOutcome(payment, listing, carrier, { stageConfigured: true });
    const changes = [];
    if (str(fresh.properties.quote_number).toUpperCase() !== referenceId) changes.push('Quote Number changed');
    if (fresh.properties[config.requestProperty] !== cancelValue) changes.push(`Cancellation Request is no longer "${config.cancelLabel}"`);
    if (str(fresh.properties.hs_pipeline_stage) !== str(ticket.properties.hs_pipeline_stage)) changes.push('the ticket stage changed');
    if (changes.length && outcome.readyToClose) {
      outcome = { ...outcome, readyToClose: false, cancellationStatus: 'action_required' };
      finalCheckNote = `The ticket changed while the cancellation was processed (${changes.join('; ')}), so it was not moved.`;
      outcome.message = `Cancellation needs attention before it can be completed. ${finalCheckNote} ${paymentSentence(payment)}`;
    }
  }

  // 6. HubSpot result (and the stage move when everything is settled).
  const moveToStageId = outcome.readyToClose ? config.customerCanceledStageId : null;
  const written = await writeCancellationOutcome(ticket.id, referenceId, {
    cancellationStatus: outcome.cancellationStatus,
    message: outcome.message,
    cardHoldStatus: outcome.cardHoldStatus,
    moveToStageId,
  });
  const ticketMoved = !!(moveToStageId && written.stageMoved);
  const hubspotOk = written.propertiesWritten && (!moveToStageId || written.stageMoved);
  const cancellationStatus = outcome.cancellationStatus === 'completed' && !ticketMoved ? 'in_progress' : outcome.cancellationStatus;

  try {
    await saveCancellationProgress(referenceId, {
      listing_outcome: listing.outcome,
      cancellation_status: cancellationStatus,
      completed_at: cancellationStatus === 'completed' ? new Date().toISOString() : null,
      hubspot_synced_at: hubspotOk ? new Date().toISOString() : null,
      last_error: hubspotOk ? finalCheckNote : 'HubSpot update failed; retry the request.',
    });
  } catch (err) {
    console.error(`Cancellation ${referenceId}: could not save progress:`, err.message);
  }

  const body = {
    ...common,
    cancellationStatus,
    listingResult: listing.outcome,
    carrierResult: carrier.outcome,
    ticketMovedToCustomerCanceled: ticketMoved,
    message: outcome.message,
  };
  if (!hubspotOk) {
    return infra(502, 'hubspot_sync_failed', {
      ...body,
      message: `${outcome.message} HubSpot could not be updated with this result; retrying is safe and repeats no payment action.`,
    });
  }
  if (cancellationStatus === 'completed') return handled('cancellation_completed', 'none', body);
  // retry_later only when an unfinished payment step is the ONLY blocker; anything else needs staff.
  if (cancellationStatus === 'in_progress' && outcome.retryable) return handled('retry_later', 'retry_later', body);
  return handled('action_required', 'staff_task', body);
}

function safeParse(s) {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}
