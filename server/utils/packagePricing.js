// Single source of truth for "what should a Gold or Silver authorization
// cost," used by both session creation (bookingRouter.js) and webhook
// verification (stripeWebhookRouter.js) — so the webhook is independently
// re-deriving the expected amount from current pricing, not just trusting
// whatever was stored when the session was created minutes (or longer)
// earlier.
export function computeAuthorizationAmount(quote, pkg) {
  return pkg === 'silver' ? quote.silverFee : quote.goldTotal;
}

export function computeAuthorizationAmountCents(quote, pkg) {
  const amount = computeAuthorizationAmount(quote, pkg);
  if (amount == null || amount === '') return null;
  const cents = Math.round(Number(amount) * 100);
  return Number.isFinite(cents) && cents > 0 ? cents : null;
}

// Used as the Stripe idempotency key on checkout.sessions.create()
// (bookingRouter.js) — deterministic, not random, so a genuine retry of
// the exact same request (double-click, a second tab, a client-side
// network retry) reaches Stripe with the SAME key and gets back the SAME
// Checkout Session instead of creating a second one, while a legitimate
// price change (amountCents differs) naturally busts the cache instead of
// returning a stale response for a request that's actually different.
//
// priorAttemptId (RA-01 Phase 2B) identifies WHICH authorization attempt
// this is: the id of the booking's most recent payment_authorizations row
// that is no longer 'pending' (getLatestConcludedAttemptId), or null for the
// first attempt. Retries of one attempt see the same value, so they keep
// reusing one key and one Checkout Session. Once that attempt concludes
// (authorized and later expired or released, checkout expired, failed),
// the next attempt sees a newer id and gets a new key, so Stripe never
// replays the earlier, finished Checkout Session for a renewal. Ids are
// never reused, so a key can never come back.
export function buildCheckoutIdempotencyKey({ referenceId, pkg, amountCents, priorAttemptId = null }) {
  return `checkout_${referenceId}_${pkg}_${amountCents}_after_${priorAttemptId ?? 'none'}`;
}

// Stripe refused an idempotent request instead of replaying it: the key was
// reused with different parameters (stripe-node StripeIdempotencyError,
// raw type 'idempotency_error'), or another request with the same key is
// still in flight (code 'idempotency_key_in_use'). Either way no new
// Checkout Session was created.
export function isCheckoutIdempotencyConflict(err) {
  return err?.type === 'StripeIdempotencyError'
    || err?.rawType === 'idempotency_error'
    || err?.code === 'idempotency_key_in_use';
}
