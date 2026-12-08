// Supabase access for booking cancellations (booking_cancellations_setup.sql). Every write to
// payment_authorizations here is WHERE-guarded on the status the caller read, the same
// optimistic pattern as utils/paymentAuthorizations.js, so a concurrent capture, webhook or
// duplicate cancellation request can never be overwritten.
import supabase from '../supabaseClient.js';

const AUTHORIZATION_COLUMNS =
  'id, status, status_reason, stripe_payment_intent_id, stripe_checkout_session_id, amount_cents, captured_amount_cents, captured_at, authorized_at, created_at';

/**
 * Records (or re-records) a cancellation request. Serialized with capture claims by the
 * record_cancellation_request() advisory lock: once this returns, no new capture can claim this
 * booking's hold.
 */
export async function recordCancellationRequest(referenceId, ticketId) {
  const { data, error } = await supabase.rpc('record_cancellation_request', {
    p_reference_id: referenceId,
    p_ticket_id: ticketId ?? null,
  });
  if (error) throw error;
  return Array.isArray(data) ? data[0] : data;
}

/** The cancellation request for this reference, or null if staff never asked to cancel it. */
export async function getCancellationRequest(referenceId) {
  const { data, error } = await supabase
    .from('booking_cancellations')
    .select('reference_id, hubspot_ticket_id, payment_outcome, payment_detail, payment_authorization_id, listing_outcome, cancellation_status, completed_at')
    .eq('reference_id', referenceId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function saveCancellationProgress(referenceId, fields) {
  const { error } = await supabase
    .from('booking_cancellations')
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq('reference_id', referenceId);
  if (error) throw error;
}

/** Every authorization row for the booking, newest first. */
export async function getAuthorizationsForCancellation(referenceId) {
  const { data, error } = await supabase
    .from('payment_authorizations')
    .select(AUTHORIZATION_COLUMNS)
    .eq('reference_id', referenceId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

/**
 * Claims a row for release: moves it from the status the caller read to 'canceling'. Exactly
 * one of capture (authorized -> capturing) and release (authorized -> canceling) can win a row.
 */
export async function claimAuthorizationForRelease(id, fromStatus) {
  const { data, error } = await supabase
    .from('payment_authorizations')
    .update({ status: 'canceling', updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('status', fromStatus)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return !!data;
}

/**
 * Records the confirmed result of a release attempt on a row this flow claimed.
 * status: 'canceled' | 'expired' | 'failed' | 'captured' | 'cancel_uncertain'.
 * Captured amounts are written only when Stripe showed the payment was in fact captured.
 */
export async function finishRelease(id, { status, reason, at, capturedAmountCents, capturedAt }) {
  const update = { status, status_reason: reason || null, updated_at: new Date().toISOString() };
  if (status === 'canceled' || status === 'expired' || status === 'failed') update.canceled_at = at || new Date().toISOString();
  if (status === 'captured') {
    update.captured_amount_cents = capturedAmountCents;
    update.captured_at = capturedAt;
  }
  const { data, error } = await supabase
    .from('payment_authorizations')
    .update(update)
    .eq('id', id)
    .in('status', ['canceling', 'cancel_uncertain'])
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return !!data;
}
