// The exact argument shapes production passes to Stripe today (RA-01 Phase 2E, E1 plan section 3),
// copied from the call sites listed with each entry. Used by stripeFacade.test.js to prove the
// restricted facade accepts and forwards every one of them unchanged. Synthetic IDs only.

const PRODUCTION_CHECKOUT_PARAMS = () => ({
  mode: 'payment',
  client_reference_id: 'RA-100300',
  submit_type: 'book',
  custom_text: { submit: { message: 'Your card will be authorized for this amount, not charged. We charge it only after a carrier accepts your shipment and we confirm the carrier assignment.' } },
  metadata: { reference_id: 'RA-100300', package: 'gold' },
  payment_intent_data: {
    capture_method: 'manual',
    metadata: { reference_id: 'RA-100300', package: 'gold' },
  },
  line_items: [{
    price_data: {
      currency: 'usd',
      product_data: { name: 'Gold package booking authorization — RA-100300' },
      unit_amount: 185000,
    },
    quantity: 1,
  }],
  success_url: 'https://www.roadamericatransport.com/book/gold?token=abc.def&payment=success',
  cancel_url: 'https://www.roadamericatransport.com/book/gold?token=abc.def&payment=canceled',
});

export const CALL_SHAPES = [
  { site: 'routes/bookingRouter.js:536', op: 'checkout.sessions.create', args: () => [PRODUCTION_CHECKOUT_PARAMS(), { idempotencyKey: 'checkout_RA-100300_gold_185000_after_none' }] },
  { site: 'payments/authorizationReconciler.js:113,278; payments/authorizationAlerts.js:316; utils/amountMismatchHold.js:35; utils/cancellationPayment.js:162,173', op: 'checkout.sessions.retrieve', args: () => ['cs_test_a1B2c3'] },
  { site: 'routes/bookingRouter.js:605; utils/cancellationPayment.js:170', op: 'checkout.sessions.expire', args: () => ['cs_test_a1B2c3'] },
  { site: 'routes/stripeWebhookRouter.js:196', op: 'paymentIntents.retrieve', args: () => ['pi_3Abc123', { expand: ['latest_charge'] }] },
  { site: 'routes/hubspotSyncRouter.js:189,302; payments/authorizationReconciler.js:103,300; payments/authorizationAlerts.js:301,320; utils/amountMismatchHold.js:42; utils/cancellationPayment.js:66', op: 'paymentIntents.retrieve', args: () => ['pi_3Abc123'] },
  { site: 'routes/hubspotSyncRouter.js:281', op: 'paymentIntents.capture', args: () => ['pi_3Abc123', { amount_to_capture: 185000 }, { idempotencyKey: 'capture_12' }] },
  { site: 'routes/hubspotSyncRouter.js:281 (bigint column returned as a decimal string)', op: 'paymentIntents.capture', args: () => ['pi_3Abc123', { amount_to_capture: '185000' }, { idempotencyKey: 'capture_12' }] },
  { site: 'routes/stripeWebhookRouter.js:244; utils/cancellationPayment.js:109', op: 'paymentIntents.cancel', args: () => ['pi_3Abc123', { cancellation_reason: 'requested_by_customer' }, { idempotencyKey: 'cancel_12' }] },
  { site: 'routes/stripeWebhookRouter.js:325', op: 'paymentIntents.cancel', args: () => ['pi_3Abc123'] },
];

export { PRODUCTION_CHECKOUT_PARAMS };
