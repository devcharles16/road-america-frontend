// Thin wrapper so every caller gets the same configured client, plus an
// explicit environment safeguard: STRIPE_ENVIRONMENT must be set to
// 'sandbox' or 'live', and must AGREE with what STRIPE_SECRET_KEY's own
// prefix says it is. A live key (sk_live_... or rk_live_...) is refused
// unless STRIPE_ENVIRONMENT is explicitly 'live' — so accidentally
// dropping a live key into a sandbox deployment (or vice versa) fails
// loudly at startup instead of silently processing real charges as if
// they were sandbox test transactions. Both standard secret keys
// (sk_...) and restricted keys (rk_...) are accepted identically — the
// Stripe SDK itself treats them the same (just a string in the
// Authorization header); actual permission enforcement for a restricted
// key happens server-side on Stripe's end, independent of this check.
import Stripe from 'stripe';

let client = null;
let cachedMode = null;

/**
 * Pure validation, extracted from getStripeClient() so it can be unit
 * tested directly without constructing a real Stripe client or touching
 * the module-level cache below. Throws on any violation; callers that
 * want the actual client call getStripeClient() instead.
 */
export function validateStripeKeyEnvironment(secretKey, environment) {
  if (!secretKey) throw new Error('STRIPE_SECRET_KEY is not set');

  if (environment !== 'sandbox' && environment !== 'live') {
    throw new Error("STRIPE_ENVIRONMENT must be set to 'sandbox' or 'live'");
  }

  const keyLooksLive = secretKey.startsWith('sk_live_') || secretKey.startsWith('rk_live_');
  const keyLooksTest = secretKey.startsWith('sk_test_') || secretKey.startsWith('rk_test_');
  if (!keyLooksLive && !keyLooksTest) {
    throw new Error('STRIPE_SECRET_KEY does not look like a Stripe secret key (expected sk_test_/rk_test_... or sk_live_/rk_live_...)');
  }
  if (keyLooksLive && environment !== 'live') {
    throw new Error("STRIPE_SECRET_KEY is a live key but STRIPE_ENVIRONMENT is not 'live' — refusing to start to avoid accidentally processing real charges.");
  }
  if (keyLooksTest && environment !== 'sandbox') {
    throw new Error("STRIPE_SECRET_KEY is a sandbox/test key but STRIPE_ENVIRONMENT is not 'sandbox' — refusing to start.");
  }
}

// ---------------------------------------------------------------------------
// Restricted Stripe facade (RA-01 Phase 2E, E1).
//
// getStripeClient() returns this facade, never the raw SDK. It exposes only the Stripe operations
// production uses, each accepting only the argument shapes production passes today. Anything else
// (another operation, an extra or unexpected parameter, off-session or saved-payment parameters,
// automatic capture) is rejected BEFORE the SDK is called, so a guard failure always means
// "Stripe was not contacted".
//
//   checkout.sessions.create(params, { idempotencyKey })   params: exact allowlist (manual capture, Book button, authorization message)
//   checkout.sessions.retrieve(id)
//   checkout.sessions.expire(id)
//   paymentIntents.retrieve(id [, { expand: ['latest_charge'] }])
//   paymentIntents.capture(id, { amount_to_capture }, { idempotencyKey })
//   paymentIntents.cancel(id)
//   paymentIntents.cancel(id, { cancellation_reason: 'requested_by_customer' }, { idempotencyKey })
//   webhooks.constructEvent(rawBody, signature, secret)    forwarded unchanged (local verification)
//
// Each call is forwarded with the same arguments, the same argument count and the SDK's own method
// binding, and the SDK's own result: the returned promise and any error object are passed through
// untouched, so error handling (isAmbiguousStripeError, err.type, err.code) behaves exactly as
// before. Guard failures reject with RestrictedStripeOperationError; its message names the
// operation and the offending parameter path only, never a value, an ID or a credential.
// Every level of the facade is frozen. Adding an operation or parameter is a reviewed change here.
// ---------------------------------------------------------------------------

export class RestrictedStripeOperationError extends Error {
  constructor(operation, problem) {
    super(`Restricted Stripe operation refused: ${operation} (${problem}).`);
    this.name = 'RestrictedStripeOperationError';
    this.type = 'RestrictedStripeOperation';
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

function refuse(operation, problem) {
  throw new RestrictedStripeOperationError(operation, problem);
}

// Guard messages contain only static text from this module: the operation name, an approved
// parameter path and a generic description. A caller-supplied key name or value is never echoed.
//
// Structure checks look at EVERY own property (Reflect.ownKeys: including symbols and
// non-enumerable properties). Each must be an ordinary enumerable data property, so nothing can be
// hidden from the check, skipped by the SDK's encoder, or computed differently when the SDK reads
// it (getters).
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function assertPlainDataProperties(operation, path, value) {
  for (const k of Reflect.ownKeys(value)) {
    const d = Object.getOwnPropertyDescriptor(value, k);
    if (!d || !('value' in d) || !d.enumerable) refuse(operation, `${path} contains a non-data or hidden property`);
  }
}

function exactKeys(operation, path, value, keys) {
  if (!isPlainObject(value)) refuse(operation, `${path} must be a plain object`);
  assertPlainDataProperties(operation, path, value);
  for (const k of Reflect.ownKeys(value)) if (typeof k !== 'string' || !keys.includes(k)) refuse(operation, `${path} contains an unexpected parameter`);
  for (const k of keys) if (!hasOwn(value, k)) refuse(operation, `missing parameter ${path}.${k}`);
}

/** An ordinary array of exactly `length` elements: indices 0..length-1 and nothing else. */
function exactArray(operation, path, value, length) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length !== length) {
    refuse(operation, `${path} must be an array of exactly ${length} element(s)`);
  }
  const expected = [...Array.from({ length }, (_, i) => String(i)), 'length'];
  const own = Reflect.ownKeys(value);
  if (own.length !== expected.length || !expected.every((k) => own.includes(k))) refuse(operation, `${path} contains unexpected array properties`);
  for (let i = 0; i < length; i += 1) {
    const d = Object.getOwnPropertyDescriptor(value, String(i));
    if (!d || !('value' in d) || !d.enumerable) refuse(operation, `${path} contains a non-data or hidden element`);
  }
}

const nonEmptyString = (v) => typeof v === 'string' && v.length > 0;
// Positive whole number of cents, as a number or its canonical decimal string (bigint columns),
// capped at 12 digits (far above any booking amount) so absurd values are refused.
const MAX_CENTS = 999_999_999_999;
const positiveInteger = (v) => (Number.isSafeInteger(v) && v > 0 && v <= MAX_CENTS) || (typeof v === 'string' && /^[1-9][0-9]{0,11}$/.test(v));

function assertArgCount(operation, args, allowed) {
  if (!allowed.includes(args.length)) refuse(operation, `unexpected number of arguments (${args.length})`);
}

function assertId(operation, id, prefix) {
  if (typeof id !== 'string' || !new RegExp(`^${prefix}_[A-Za-z0-9_]+$`).test(id)) refuse(operation, 'invalid object id');
}

function assertIdempotencyOptions(operation, options) {
  exactKeys(operation, 'options', options, ['idempotencyKey']);
  if (!nonEmptyString(options.idempotencyKey)) refuse(operation, 'options.idempotencyKey must be a non-empty string');
}

const BOOKING_METADATA_KEYS = ['reference_id', 'package'];

function assertBookingMetadata(operation, path, metadata) {
  exactKeys(operation, path, metadata, BOOKING_METADATA_KEYS);
  for (const k of BOOKING_METADATA_KEYS) if (!nonEmptyString(metadata[k])) refuse(operation, `${path}.${k} must be a non-empty string`);
}

const httpUrl = (v) => typeof v === 'string' && /^https?:\/\//.test(v);

/** The exact Checkout Session parameters production sends (bookingRouter create-checkout-session-by-token). */
function assertCheckoutCreateParams(operation, params) {
  exactKeys(operation, 'params', params, ['mode', 'client_reference_id', 'submit_type', 'custom_text', 'metadata', 'payment_intent_data', 'line_items', 'success_url', 'cancel_url']);
  // Display only (Release 2): Stripe's button reads "Book" and shows the authorization message.
  // Never customer details: customer_email and customer stay refused by the exact key list.
  if (params.submit_type !== 'book') refuse(operation, 'params.submit_type must be book');
  exactKeys(operation, 'params.custom_text', params.custom_text, ['submit']);
  exactKeys(operation, 'params.custom_text.submit', params.custom_text.submit, ['message']);
  if (!nonEmptyString(params.custom_text.submit.message) || params.custom_text.submit.message.length > 1200) refuse(operation, 'params.custom_text.submit.message must be a non-empty string of at most 1200 characters');
  if (params.mode !== 'payment') refuse(operation, 'params.mode must be payment');
  if (!nonEmptyString(params.client_reference_id)) refuse(operation, 'params.client_reference_id must be a non-empty string');
  assertBookingMetadata(operation, 'params.metadata', params.metadata);
  exactKeys(operation, 'params.payment_intent_data', params.payment_intent_data, ['capture_method', 'metadata']);
  if (params.payment_intent_data.capture_method !== 'manual') refuse(operation, 'params.payment_intent_data.capture_method must be manual');
  assertBookingMetadata(operation, 'params.payment_intent_data.metadata', params.payment_intent_data.metadata);
  exactArray(operation, 'params.line_items', params.line_items, 1);
  const item = params.line_items[0];
  exactKeys(operation, 'params.line_items[0]', item, ['price_data', 'quantity']);
  if (item.quantity !== 1) refuse(operation, 'params.line_items[0].quantity must be 1');
  exactKeys(operation, 'params.line_items[0].price_data', item.price_data, ['currency', 'product_data', 'unit_amount']);
  if (item.price_data.currency !== 'usd') refuse(operation, 'params.line_items[0].price_data.currency must be usd');
  if (!positiveInteger(item.price_data.unit_amount)) refuse(operation, 'params.line_items[0].price_data.unit_amount must be a positive integer');
  exactKeys(operation, 'params.line_items[0].price_data.product_data', item.price_data.product_data, ['name']);
  if (!nonEmptyString(item.price_data.product_data.name)) refuse(operation, 'params.line_items[0].price_data.product_data.name must be a non-empty string');
  if (!httpUrl(params.success_url)) refuse(operation, 'params.success_url must be an http(s) URL');
  if (!httpUrl(params.cancel_url)) refuse(operation, 'params.cancel_url must be an http(s) URL');
}

/**
 * Wraps one SDK method. `check` validates the arguments (throwing RestrictedStripeOperationError);
 * on success the SDK method is invoked on its own namespace object (preserving binding) with the
 * original arguments, and its own return value (promise) is returned as-is. A guard failure is
 * returned as a rejected promise, matching the asynchronous behaviour of the SDK call it replaces.
 */
function guardedAsync(getNamespace, method, check) {
  return function restrictedStripeCall(...args) {
    try {
      check(args);
    } catch (err) {
      return Promise.reject(err);
    }
    const namespace = getNamespace();
    return namespace[method](...args);
  };
}

/**
 * Builds the frozen restricted facade over a Stripe SDK instance. Exported for tests (which pass an
 * offline fake); production code obtains the facade only through getStripeClient().
 */
export function createStripeFacade(sdk) {
  return Object.freeze({
    checkout: Object.freeze({
      sessions: Object.freeze({
        create: guardedAsync(() => sdk.checkout.sessions, 'create', (args) => {
          assertArgCount('checkout.sessions.create', args, [2]);
          assertCheckoutCreateParams('checkout.sessions.create', args[0]);
          assertIdempotencyOptions('checkout.sessions.create', args[1]);
        }),
        retrieve: guardedAsync(() => sdk.checkout.sessions, 'retrieve', (args) => {
          assertArgCount('checkout.sessions.retrieve', args, [1]);
          assertId('checkout.sessions.retrieve', args[0], 'cs');
        }),
        expire: guardedAsync(() => sdk.checkout.sessions, 'expire', (args) => {
          assertArgCount('checkout.sessions.expire', args, [1]);
          assertId('checkout.sessions.expire', args[0], 'cs');
        }),
      }),
    }),
    paymentIntents: Object.freeze({
      retrieve: guardedAsync(() => sdk.paymentIntents, 'retrieve', (args) => {
        assertArgCount('paymentIntents.retrieve', args, [1, 2]);
        assertId('paymentIntents.retrieve', args[0], 'pi');
        if (args.length === 2) {
          exactKeys('paymentIntents.retrieve', 'params', args[1], ['expand']);
          exactArray('paymentIntents.retrieve', 'params.expand', args[1].expand, 1);
          if (args[1].expand[0] !== 'latest_charge') refuse('paymentIntents.retrieve', "params.expand must be ['latest_charge']");
        }
      }),
      capture: guardedAsync(() => sdk.paymentIntents, 'capture', (args) => {
        assertArgCount('paymentIntents.capture', args, [3]);
        assertId('paymentIntents.capture', args[0], 'pi');
        exactKeys('paymentIntents.capture', 'params', args[1], ['amount_to_capture']);
        if (!positiveInteger(args[1].amount_to_capture)) refuse('paymentIntents.capture', 'params.amount_to_capture must be a positive integer');
        assertIdempotencyOptions('paymentIntents.capture', args[2]);
      }),
      cancel: guardedAsync(() => sdk.paymentIntents, 'cancel', (args) => {
        assertArgCount('paymentIntents.cancel', args, [1, 3]);
        assertId('paymentIntents.cancel', args[0], 'pi');
        if (args.length === 3) {
          exactKeys('paymentIntents.cancel', 'params', args[1], ['cancellation_reason']);
          if (args[1].cancellation_reason !== 'requested_by_customer') refuse('paymentIntents.cancel', 'params.cancellation_reason must be requested_by_customer');
          assertIdempotencyOptions('paymentIntents.cancel', args[2]);
        }
      }),
    }),
    webhooks: Object.freeze({
      // Synchronous, like the SDK's: verifies the signature locally (no network) and returns the
      // event, or throws the SDK's own signature error.
      constructEvent(...args) {
        assertArgCount('webhooks.constructEvent', args, [3]);
        return sdk.webhooks.constructEvent(...args);
      },
    }),
  });
}

export function getStripeClient() {
  if (client) return client;

  const secretKey = process.env.STRIPE_SECRET_KEY;
  const environment = process.env.STRIPE_ENVIRONMENT;
  validateStripeKeyEnvironment(secretKey, environment);

  cachedMode = environment;
  // The SDK instance stays private to this module; callers only ever receive the facade.
  client = createStripeFacade(new Stripe(secretKey));
  return client;
}

/** 'sandbox' | 'live' — only valid after getStripeClient() has run once. */
export function getStripeEnvironment() {
  return cachedMode;
}

// Used by the capture flow (hubspotSyncRouter.js) to decide whether a
// failed stripe.paymentIntents.capture() call means "Stripe definitely
// did not process this" (safe to record as a clean failure) or "we don't
// actually know what Stripe's server did" (never safe to assume either
// way — must retrieve the PaymentIntent directly to find out). A
// StripeConnectionError means the request may never have reached Stripe,
// or may have reached it but the response was lost — genuinely ambiguous
// either way. A StripeAPIError (Stripe's own 5xx) means Stripe itself
// hit an error, which can likewise happen before or after the capture
// was actually applied internally. Every other Stripe error type (an
// invalid-request rejection, e.g. "already canceled", a rate limit which
// means the request never started, etc.) is a certain, trustworthy
// answer — no retrieve needed. An error with no `.type` at all (not a
// Stripe SDK error — e.g. a raw network exception) is treated the same
// as ambiguous, out of caution: better to double-check with Stripe than
// to assume a failure that didn't happen.
const AMBIGUOUS_STRIPE_ERROR_TYPES = new Set(['StripeConnectionError', 'StripeAPIError']);

export function isAmbiguousStripeError(err) {
  if (!err) return false;
  if (!err.type) return true;
  return AMBIGUOUS_STRIPE_ERROR_TYPES.has(err.type);
}
