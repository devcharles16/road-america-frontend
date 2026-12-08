// Booking rules that sit between pricing and payment: confirmed carrier assignment before capture,
// clean-up when an authorization is lost, and preserving accepted terms when an authorization is
// renewed. Uses existing data only:
//   - Website Tracking Status mirrored from HubSpot (shipments.status once a shipment exists,
//     otherwise quotes.website_tracking_status; see tracking_bridge_setup.sql);
//   - booking_details (customer confirmation / location review state);
//   - payment_authorizations (amount_cents, authorized_at, status).
import supabase from '../supabaseClient.js';
import { hasActiveAuthorization } from './paymentAuthorizations.js';
import { unlockBookingDetailsAfterAuthorizationLoss } from './bookingDetails.js';
import { syncCardHoldStatusToHubspot } from './hubspotTickets.js';
import { computeAuthorizationAmountCents } from './packagePricing.js';

// Website Tracking Status values that mean a Confirmed Carrier Assignment has happened (or the
// move has progressed beyond it). "Carrier Assigned" must be set in HubSpot only once the carrier
// has accepted, Road America has approved the carrier, and the assignment matches the
// customer-approved price and material terms.
// "Driver Assigned" is the legacy value the site already treats as "Carrier Assigned"
// (TrackingPage normalizeStatus; staff dashboard), so it is accepted the same way.
export const CONFIRMED_ASSIGNMENT_STATUSES = ['Carrier Assigned', 'Driver Assigned', 'In Transit', 'Delivered'];

/** Website Tracking Status mirrored from HubSpot: the shipment's once booked, else the quote's. */
export async function getCurrentTrackingStatus(referenceId) {
  return currentTrackingStatus(referenceId);
}

async function currentTrackingStatus(referenceId) {
  const { data: shipment, error: shipmentErr } = await supabase
    .from('shipments').select('status').eq('reference_id', referenceId).maybeSingle();
  if (shipmentErr) throw shipmentErr;
  if (shipment) return shipment.status ?? null;
  const { data: quote, error: quoteErr } = await supabase
    .from('quotes').select('website_tracking_status').eq('reference_id', referenceId).maybeSingle();
  if (quoteErr) throw quoteErr;
  return quote?.website_tracking_status ?? null;
}

/**
 * Whether payment may be captured for this booking: the carrier assignment is confirmed and no
 * customer confirmation or location review is outstanding. Returns { ready, reason }.
 */
export async function checkCaptureReadiness(referenceId) {
  const status = await currentTrackingStatus(referenceId);
  if (!CONFIRMED_ASSIGNMENT_STATUSES.includes(status)) {
    return {
      ready: false,
      reason: `Carrier assignment is not confirmed (Website Tracking Status is "${status ?? 'not set'}"). Set it to "Carrier Assigned" only after the carrier has accepted, Road America has approved the carrier, and the assignment matches the customer-approved price and terms, then request capture again.`,
    };
  }
  const { data: details, error } = await supabase
    .from('booking_details').select('status, pending_customer_confirmation').eq('reference_id', referenceId).maybeSingle();
  if (error) throw error;
  if (details?.pending_customer_confirmation || details?.status === 'review_required') {
    return {
      ready: false,
      reason: 'Booking details are awaiting review or customer confirmation, so the assignment cannot match approved terms yet. Resolve that first, then request capture again.',
    };
  }
  return { ready: true, reason: null };
}

/**
 * After Stripe has released an authorization, makes the booking renewable again and tells
 * employees in HubSpot — but only if no other authorization is still active for this reference.
 * Safe to call more than once.
 */
export async function releaseBookingAfterAuthorizationLoss(referenceId) {
  if (!referenceId) return false;
  if (await hasActiveAuthorization(referenceId)) return false;
  try {
    await unlockBookingDetailsAfterAuthorizationLoss(referenceId);
  } catch (err) {
    console.error(`Failed to unlock booking_details for ${referenceId} after authorization loss:`, err);
  }
  await syncCardHoldStatusToHubspot(referenceId, 'Not Authorized');
  return true;
}

/**
 * Terms for a NEW authorization of this booking.
 *
 * Once the customer has accepted terms (an authorization reached authorized_at), they are kept for
 * every later authorization, however the earlier hold ended (expired, released by staff, failed
 * capture):
 *   - Gold: the accepted all-inclusive amount;
 *   - Silver: the amount payable to Road America follows current pricing, and any difference from
 *     the accepted amount is shown to the customer and must be accepted at checkout (amountChanged).
 * Accepted terms are replaced by current pricing only after the customer explicitly accepts a
 * revised booking through the existing revision confirmation (booking_details.customer_confirmed_at
 * later than the accepted authorization). While a revision awaits confirmation
 * (pending_customer_confirmation), the revised (current) pricing is what the customer reviews;
 * checkout stays blocked until they confirm it.
 *
 * Returns { amountCents, renewal, previousAmountCents, amountChanged, revision }
 * where revision is null, 'pending' or 'accepted'.
 */
export async function resolveAuthorizationTerms(referenceId, pkg, quote) {
  const current = {
    amountCents: computeAuthorizationAmountCents(quote, pkg),
    renewal: false,
    previousAmountCents: null,
    amountChanged: false,
    revision: null,
  };
  const { data: rows, error } = await supabase
    .from('payment_authorizations')
    .select('status, package, amount_cents, authorized_at, created_at')
    .eq('reference_id', referenceId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  const accepted = (rows || []).find((r) => r.authorized_at && r.package === pkg);
  if (!accepted) return current;

  const { data: details, error: detailsErr } = await supabase
    .from('booking_details')
    .select('pending_customer_confirmation, customer_confirmed_at')
    .eq('reference_id', referenceId)
    .maybeSingle();
  if (detailsErr) throw detailsErr;
  const revisionAccepted = !!(details?.customer_confirmed_at && accepted.authorized_at
    && new Date(details.customer_confirmed_at).getTime() > new Date(accepted.authorized_at).getTime());
  const revisionPending = !!details?.pending_customer_confirmation;

  const previousAmountCents = accepted.amount_cents;
  if (revisionAccepted || revisionPending) {
    return {
      ...current,
      renewal: true,
      previousAmountCents,
      amountChanged: current.amountCents !== previousAmountCents,
      revision: revisionAccepted ? 'accepted' : 'pending',
    };
  }

  if (pkg === 'gold') {
    return { amountCents: previousAmountCents, renewal: true, previousAmountCents, amountChanged: false, revision: null };
  }
  return {
    amountCents: current.amountCents,
    renewal: true,
    previousAmountCents,
    amountChanged: current.amountCents !== previousAmountCents,
    revision: null,
  };
}
