// Checkout guard for an unresolved amount_mismatch (RA-01 Phase 2B).
//
// A mismatched authorization is a live Stripe hold the booking does not accept, so it blocks any
// further checkout until Stripe confirms the hold has ended. The payment_intent.canceled webhook
// normally records that; this check covers a missed or delayed webhook, so a booking is never
// locked out after its hold is gone. It only ever reads from Stripe: it never captures or releases.
//
// Decision on the PaymentIntent (by the row's recorded id, else via its Checkout Session):
//   canceled                   hold ended -> the row is resolved; checkout re-evaluates as usual
//   requires_capture           hold live -> blocked
//   processing                 blocked
//   succeeded                  money captured -> blocked and logged for staff review
//   anything else, or no reply blocked and logged (never assumed safe to replace)
import { getActiveAuthorization, resolveAmountMismatchHold } from './paymentAuthorizations.js';
import { isExpiryCancellationReason } from './authorizationExpiry.js';

export const AMOUNT_MISMATCH_CHECKOUT_MESSAGE = 'Your payment authorization requires review. Please do not submit another payment. Contact Road America for assistance.';

const piIdOf = (v) => (typeof v === 'string' ? v : v?.id || null);

/**
 * Returns true when checkout for this booking must be blocked because of an unresolved amount
 * mismatch. Returns false when there is none, or when Stripe confirmed its hold ended (the row is
 * then resolved, and the caller's normal eligibility checks decide the rest).
 */
export async function checkoutBlockedByAmountMismatch(getStripe, referenceId) {
  const row = await getActiveAuthorization(referenceId);
  if (row?.status !== 'amount_mismatch') return false;

  let piId = row.stripe_payment_intent_id;
  let pi;
  try {
    const stripe = getStripe();
    if (!piId && row.stripe_checkout_session_id) {
      const session = await stripe.checkout.sessions.retrieve(row.stripe_checkout_session_id);
      piId = piIdOf(session?.payment_intent);
    }
    if (!piId) {
      console.error(`Amount mismatch for ${referenceId} (row ${row.id}) has no PaymentIntent to verify; checkout blocked.`);
      return true;
    }
    pi = await stripe.paymentIntents.retrieve(piId);
  } catch (err) {
    console.error(`Could not verify the mismatched hold for ${referenceId} (row ${row.id}) in Stripe; checkout blocked:`, err?.message || err);
    return true;
  }

  switch (pi?.status) {
    case 'canceled': {
      const status = isExpiryCancellationReason(pi.cancellation_reason) ? 'expired' : 'canceled';
      await resolveAmountMismatchHold(row.id, { status, stripeReason: pi.cancellation_reason, source: 'verified at checkout' });
      // Whether this call or a concurrent webhook resolved it, the caller re-checks every
      // eligibility rule (including any other active hold) on current data.
      return false;
    }
    case 'requires_capture':
    case 'processing':
      return true;
    case 'succeeded':
      console.error(`Mismatched authorization for ${referenceId} (row ${row.id}, PaymentIntent ${piId}) shows as captured in Stripe; checkout blocked. Staff review required.`);
      return true;
    default:
      console.error(`Mismatched authorization for ${referenceId} (row ${row.id}, PaymentIntent ${piId}) is in unexpected Stripe status "${pi?.status ?? 'unknown'}"; checkout blocked.`);
      return true;
  }
}
