// Restricted Stripe facade (RA-01 Phase 2E, E1). Offline only: an in-process fake SDK, plus the real
// stripe-node SDK for local webhook signature verification (no network request is ever made).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import { createStripeFacade, RestrictedStripeOperationError, isAmbiguousStripeError, getStripeClient } from '../stripeClient.js';
import { CALL_SHAPES, PRODUCTION_CHECKOUT_PARAMS } from './fixtures/stripeCallShapes.js';

// ---------- fake SDK: records calls, checks method binding, returns a distinct promise ----------
function makeFakeSdk() {
  const calls = [];
  const results = new Map();
  const sdk = {};
  const method = (owner, name, opName) => function fakeSdkMethod(...args) {
    if (this !== owner()) throw new Error(`binding lost for ${opName}`);
    calls.push({ op: opName, args, argc: args.length });
    const p = Promise.resolve({ ok: opName });
    results.set(opName, p);
    return p;
  };
  sdk.checkout = { sessions: {} };
  for (const m of ['create', 'retrieve', 'expire', 'list', 'update']) sdk.checkout.sessions[m] = method(() => sdk.checkout.sessions, m, `checkout.sessions.${m}`);
  sdk.paymentIntents = {};
  for (const m of ['retrieve', 'capture', 'cancel', 'create', 'confirm', 'update', 'incrementAuthorization', 'list']) sdk.paymentIntents[m] = method(() => sdk.paymentIntents, m, `paymentIntents.${m}`);
  sdk.webhooks = {
    constructEvent(...args) {
      if (this !== sdk.webhooks) throw new Error('binding lost for webhooks.constructEvent');
      calls.push({ op: 'webhooks.constructEvent', args, argc: args.length });
      return { id: 'evt_fake' };
    },
  };
  sdk.customers = { create: method(() => sdk.customers, 'create', 'customers.create') };
  sdk.setupIntents = { create: method(() => sdk.setupIntents, 'create', 'setupIntents.create') };
  sdk.paymentMethods = { attach: method(() => sdk.paymentMethods, 'attach', 'paymentMethods.attach') };
  sdk.refunds = { create: method(() => sdk.refunds, 'create', 'refunds.create') };
  return { sdk, calls, results };
}
const resolveOp = (facade, op) => op.split('.').reduce((o, k) => o?.[k], facade);

const EXPECTED_SURFACE = [
  'checkout', 'checkout.sessions', 'checkout.sessions.create', 'checkout.sessions.expire', 'checkout.sessions.retrieve',
  'paymentIntents', 'paymentIntents.cancel', 'paymentIntents.capture', 'paymentIntents.retrieve',
  'webhooks', 'webhooks.constructEvent',
];
function surface(obj, prefix = '') {
  const out = [];
  for (const k of Reflect.ownKeys(obj)) {
    const path = prefix ? `${prefix}.${String(k)}` : String(k);
    out.push(path);
    if (obj[k] && typeof obj[k] === 'object') out.push(...surface(obj[k], path));
  }
  return out;
}
function allObjects(obj, seen = new Set()) {
  if (obj && (typeof obj === 'object' || typeof obj === 'function') && !seen.has(obj)) {
    seen.add(obj);
    for (const k of Reflect.ownKeys(obj)) {
      const d = Object.getOwnPropertyDescriptor(obj, k);
      if (d && 'value' in d) allObjects(d.value, seen);
    }
  }
  return seen;
}

describe('restricted Stripe facade: surface', () => {
  test('exposes exactly the reviewed operations and nothing else', () => {
    const { sdk } = makeFakeSdk();
    assert.deepEqual(surface(createStripeFacade(sdk)).sort(), [...EXPECTED_SURFACE].sort());
  });

  test('every level is frozen and cannot be extended or replaced', () => {
    const facade = createStripeFacade(makeFakeSdk().sdk);
    for (const path of ['', 'checkout', 'checkout.sessions', 'paymentIntents', 'webhooks']) {
      const obj = path ? resolveOp(facade, path) : facade;
      assert.ok(Object.isFrozen(obj), `${path || 'facade'} frozen`);
    }
    assert.throws(() => { 'use strict'; facade.paymentIntents.confirm = () => {}; }, TypeError);
    assert.throws(() => { facade.paymentIntents.capture = () => {}; }, TypeError);
    assert.throws(() => { facade.raw = {}; }, TypeError);
    assert.throws(() => { delete facade.checkout.sessions.create; }, TypeError);
  });

  test('no property of the facade reaches the SDK or any of its namespaces', () => {
    const { sdk } = makeFakeSdk();
    const reachable = allObjects(createStripeFacade(sdk));
    for (const inner of [sdk, sdk.checkout, sdk.checkout.sessions, sdk.paymentIntents, sdk.webhooks, sdk.customers]) {
      assert.ok(!reachable.has(inner), 'SDK object reachable from the facade');
    }
  });

  for (const [label, key, environment, pattern] of [
    ['a live key in a sandbox environment', ['sk', 'live', 'placeholderForOfflineTests'].join('_'), 'sandbox', /live key/],
    ['a test key in a live environment', 'sk_test_placeholderForOfflineTests', 'live', /sandbox\/test key/],
    ['a missing environment', 'sk_test_placeholderForOfflineTests', undefined, /STRIPE_ENVIRONMENT/],
    ['a missing key', undefined, 'sandbox', /STRIPE_SECRET_KEY is not set/],
  ]) {
    test(`getStripeClient still refuses ${label} (environment validation preserved)`, async () => {
      const saved = { k: process.env.STRIPE_SECRET_KEY, e: process.env.STRIPE_ENVIRONMENT };
      const set = (name, v) => { if (v === undefined) delete process.env[name]; else process.env[name] = v; };
      set('STRIPE_SECRET_KEY', key); set('STRIPE_ENVIRONMENT', environment);
      try {
        const fresh = await import(`../stripeClient.js?env-check-${encodeURIComponent(label)}`);
        assert.throws(() => fresh.getStripeClient(), pattern);
      } finally {
        set('STRIPE_SECRET_KEY', saved.k); set('STRIPE_ENVIRONMENT', saved.e);
      }
    });
  }

  test('getStripeClient returns the same frozen facade, never the raw SDK, and keeps environment validation', () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_placeholderForOfflineTests';
    process.env.STRIPE_ENVIRONMENT = 'sandbox';
    const a = getStripeClient();
    const b = getStripeClient();
    assert.equal(a, b);
    assert.ok(Object.isFrozen(a));
    assert.deepEqual(surface(a).sort(), [...EXPECTED_SURFACE].sort());
    for (const obj of allObjects(a)) assert.ok(!(obj instanceof Stripe), 'raw SDK instance reachable');
  });
});

describe('restricted Stripe facade: production call shapes are forwarded unchanged', () => {
  for (const shape of CALL_SHAPES) {
    test(`${shape.op} as called at ${shape.site}`, async () => {
      const { sdk, calls, results } = makeFakeSdk();
      const facade = createStripeFacade(sdk);
      const args = shape.args();
      const returned = resolveOp(facade, shape.op)(...args);
      assert.equal(returned, results.get(shape.op), 'the SDK promise itself is returned (same object)');
      assert.deepEqual(await returned, { ok: shape.op });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].op, shape.op);
      assert.equal(calls[0].argc, args.length, 'argument count preserved');
      calls[0].args.forEach((a, i) => assert.equal(a, args[i], `argument ${i} forwarded by reference`));
      assert.deepEqual(calls[0].args, shape.args(), 'arguments not modified');
    });
  }

  test('webhooks.constructEvent is synchronous and forwards its three arguments', () => {
    const { sdk, calls } = makeFakeSdk();
    const body = Buffer.from('{}');
    const out = createStripeFacade(sdk).webhooks.constructEvent(body, 't=1,v1=x', 'whsec_test');
    assert.deepEqual(out, { id: 'evt_fake' });
    assert.equal(calls[0].argc, 3); assert.equal(calls[0].args[0], body);
  });
});

describe('restricted Stripe facade: SDK behaviour is preserved', () => {
  const errorCases = [
    ['StripeConnectionError', true], ['StripeAPIError', true], ['StripeInvalidRequestError', false],
    ['StripeCardError', false], ['StripeRateLimitError', false], [undefined, true],
  ];
  for (const [type, ambiguous] of errorCases) {
    test(`an SDK error of type ${type ?? '(none)'} reaches the caller as the same object`, async () => {
      const err = Object.assign(new Error('simulated'), type ? { type } : {});
      const sdk = { paymentIntents: { capture() { return Promise.reject(err); } } };
      const facade = createStripeFacade(sdk);
      await assert.rejects(facade.paymentIntents.capture('pi_1', { amount_to_capture: 100 }, { idempotencyKey: 'k' }), (e) => e === err);
      assert.equal(isAmbiguousStripeError(err), ambiguous, 'classification unchanged');
    });
  }

  test('a synchronous SDK throw is passed through unchanged', () => {
    const err = new Error('signature');
    err.type = 'StripeSignatureVerificationError';
    const sdk = { webhooks: { constructEvent() { throw err; } } };
    assert.throws(() => createStripeFacade(sdk).webhooks.constructEvent('b', 's', 'w'), (e) => e === err);
  });

  test('guard failures are asynchronous rejections for async operations (never synchronous throws)', async () => {
    const { sdk, calls } = makeFakeSdk();
    const facade = createStripeFacade(sdk);
    let result;
    assert.doesNotThrow(() => { result = facade.paymentIntents.capture('pi_1'); });
    assert.ok(result instanceof Promise);
    await assert.rejects(result, RestrictedStripeOperationError);
    assert.equal(calls.length, 0);
  });

  test('guard errors are classified as definite (Stripe was not contacted)', async () => {
    const facade = createStripeFacade(makeFakeSdk().sdk);
    await assert.rejects(facade.paymentIntents.capture('pi_1'), (e) => {
      assert.equal(e.type, 'RestrictedStripeOperation');
      assert.equal(isAmbiguousStripeError(e), false);
      return true;
    });
  });
});

describe('restricted Stripe facade: unexpected arguments are rejected before the SDK is called', () => {
  const withParams = (mutate) => { const p = PRODUCTION_CHECKOUT_PARAMS(); mutate(p); return p; };
  const KEY = { idempotencyKey: 'checkout_x' };
  const rejections = [
    ['create: payment_intent_data.setup_future_usage', 'checkout.sessions.create', () => [withParams((p) => { p.payment_intent_data.setup_future_usage = 'off_session'; }), KEY]],
    ['create: payment_method_options.card.setup_future_usage', 'checkout.sessions.create', () => [withParams((p) => { p.payment_method_options = { card: { setup_future_usage: 'on_session' } }; }), KEY]],
    ['create: customer', 'checkout.sessions.create', () => [withParams((p) => { p.customer = 'cus_1'; }), KEY]],
    ['create: customer_creation', 'checkout.sessions.create', () => [withParams((p) => { p.customer_creation = 'always'; }), KEY]],
    ['create: customer_update', 'checkout.sessions.create', () => [withParams((p) => { p.customer_update = { address: 'auto' }; }), KEY]],
    ['create: customer_email', 'checkout.sessions.create', () => [withParams((p) => { p.customer_email = 'jane@example.com'; }), KEY]],
    ['create: saved_payment_method_options', 'checkout.sessions.create', () => [withParams((p) => { p.saved_payment_method_options = { payment_method_save: 'enabled' }; }), KEY]],
    ['create: payment_method_types', 'checkout.sessions.create', () => [withParams((p) => { p.payment_method_types = ['card']; }), KEY]],
    ['create: submit_type other than book', 'checkout.sessions.create', () => [withParams((p) => { p.submit_type = 'pay'; }), KEY]],
    ['create: submit_type missing', 'checkout.sessions.create', () => [withParams((p) => { delete p.submit_type; }), KEY]],
    ['create: custom_text beyond the submit message', 'checkout.sessions.create', () => [withParams((p) => { p.custom_text.terms_of_service_acceptance = { message: 'x' }; }), KEY]],
    ['create: custom_text.submit extra key', 'checkout.sessions.create', () => [withParams((p) => { p.custom_text.submit.extra = 'x'; }), KEY]],
    ['create: empty custom_text message', 'checkout.sessions.create', () => [withParams((p) => { p.custom_text.submit.message = ''; }), KEY]],
    ['create: custom_text message over 1200 characters', 'checkout.sessions.create', () => [withParams((p) => { p.custom_text.submit.message = 'x'.repeat(1201); }), KEY]],
    ['create: automatic capture', 'checkout.sessions.create', () => [withParams((p) => { p.payment_intent_data.capture_method = 'automatic'; }), KEY]],
    ['create: capture_method missing', 'checkout.sessions.create', () => [withParams((p) => { delete p.payment_intent_data.capture_method; }), KEY]],
    ['create: subscription mode', 'checkout.sessions.create', () => [withParams((p) => { p.mode = 'subscription'; }), KEY]],
    ['create: extra metadata key', 'checkout.sessions.create', () => [withParams((p) => { p.metadata.extra = 'x'; }), KEY]],
    ['create: nested off_session in payment_intent_data', 'checkout.sessions.create', () => [withParams((p) => { p.payment_intent_data.off_session = true; }), KEY]],
    ['create: confirm flag', 'checkout.sessions.create', () => [withParams((p) => { p.confirm = true; }), KEY]],
    ['create: second line item', 'checkout.sessions.create', () => [withParams((p) => { p.line_items.push(p.line_items[0]); }), KEY]],
    ['create: quantity 2', 'checkout.sessions.create', () => [withParams((p) => { p.line_items[0].quantity = 2; }), KEY]],
    ['create: non-usd currency', 'checkout.sessions.create', () => [withParams((p) => { p.line_items[0].price_data.currency = 'eur'; }), KEY]],
    ['create: zero amount', 'checkout.sessions.create', () => [withParams((p) => { p.line_items[0].price_data.unit_amount = 0; }), KEY]],
    ['create: fractional amount', 'checkout.sessions.create', () => [withParams((p) => { p.line_items[0].price_data.unit_amount = 10.5; }), KEY]],
    ['create: extra price_data key', 'checkout.sessions.create', () => [withParams((p) => { p.line_items[0].price_data.recurring = { interval: 'month' }; }), KEY]],
    ['create: non-http success_url', 'checkout.sessions.create', () => [withParams((p) => { p.success_url = 'javascript:alert(1)'; }), KEY]],
    ['create: expires_at (not yet approved)', 'checkout.sessions.create', () => [withParams((p) => { p.expires_at = 1800000000; }), KEY]],
    ['create: missing idempotencyKey', 'checkout.sessions.create', () => [PRODUCTION_CHECKOUT_PARAMS()]],
    ['create: empty options', 'checkout.sessions.create', () => [PRODUCTION_CHECKOUT_PARAMS(), {}]],
    ['create: extra option (stripeAccount)', 'checkout.sessions.create', () => [PRODUCTION_CHECKOUT_PARAMS(), { idempotencyKey: 'k', stripeAccount: 'acct_1' }]],
    ['create: params not a plain object', 'checkout.sessions.create', () => [Object.create({ mode: 'payment' }), KEY]],
    ['create: third argument', 'checkout.sessions.create', () => [PRODUCTION_CHECKOUT_PARAMS(), KEY, {}]],
    ['session retrieve: wrong id prefix', 'checkout.sessions.retrieve', () => ['pi_123']],
    ['session retrieve: expand', 'checkout.sessions.retrieve', () => ['cs_1', { expand: ['payment_intent'] }]],
    ['session retrieve: undefined id', 'checkout.sessions.retrieve', () => [undefined]],
    ['session expire: extra params', 'checkout.sessions.expire', () => ['cs_1', {}]],
    ['session expire: id with path characters', 'checkout.sessions.expire', () => ['cs_1/../../v1/refunds']],
    ['PI retrieve: other expand', 'paymentIntents.retrieve', () => ['pi_1', { expand: ['customer'] }]],
    ['PI retrieve: two expands', 'paymentIntents.retrieve', () => ['pi_1', { expand: ['latest_charge', 'customer'] }]],
    ['PI retrieve: extra param', 'paymentIntents.retrieve', () => ['pi_1', { expand: ['latest_charge'], client_secret: 'x' }]],
    ['PI retrieve: options object', 'paymentIntents.retrieve', () => ['pi_1', { expand: ['latest_charge'] }, { stripeAccount: 'acct_1' }]],
    ['PI retrieve: session id', 'paymentIntents.retrieve', () => ['cs_1']],
    ['capture: no params', 'paymentIntents.capture', () => ['pi_1']],
    ['capture: missing idempotency', 'paymentIntents.capture', () => ['pi_1', { amount_to_capture: 100 }]],
    ['capture: extra param', 'paymentIntents.capture', () => ['pi_1', { amount_to_capture: 100, final_capture: false }, { idempotencyKey: 'k' }]],
    ['capture: negative amount', 'paymentIntents.capture', () => ['pi_1', { amount_to_capture: -1 }, { idempotencyKey: 'k' }]],
    ['capture: amount as words', 'paymentIntents.capture', () => ['pi_1', { amount_to_capture: '100 dollars' }, { idempotencyKey: 'k' }]],
    ['capture: 13-digit amount string', 'paymentIntents.capture', () => ['pi_1', { amount_to_capture: '1000000000000' }, { idempotencyKey: 'k' }]],
    ['capture: 13-digit amount number', 'paymentIntents.capture', () => ['pi_1', { amount_to_capture: 1000000000000 }, { idempotencyKey: 'k' }]],
    ['create: 13-digit unit_amount', 'checkout.sessions.create', () => [withParams((p) => { p.line_items[0].price_data.unit_amount = 1000000000000; }), KEY]],
    ['capture: empty idempotency key', 'paymentIntents.capture', () => ['pi_1', { amount_to_capture: 100 }, { idempotencyKey: '' }]],
    ['cancel: two arguments', 'paymentIntents.cancel', () => ['pi_1', { cancellation_reason: 'requested_by_customer' }]],
    ['cancel: reason not used in production', 'paymentIntents.cancel', () => ['pi_1', { cancellation_reason: 'abandoned' }, { idempotencyKey: 'k' }]],
    ['cancel: extra param', 'paymentIntents.cancel', () => ['pi_1', { cancellation_reason: 'requested_by_customer', amount: 1 }, { idempotencyKey: 'k' }]],
    ['cancel: no idempotency with params', 'paymentIntents.cancel', () => ['pi_1', { cancellation_reason: 'requested_by_customer' }, {}]],
  ];
  for (const [name, op, args] of rejections) {
    test(name, async () => {
      const { sdk, calls } = makeFakeSdk();
      await assert.rejects(resolveOp(createStripeFacade(sdk), op)(...args()), RestrictedStripeOperationError);
      assert.equal(calls.length, 0, 'SDK was not called');
    });
  }

  test('constructEvent with the wrong number of arguments throws before the SDK is called', () => {
    const { sdk, calls } = makeFakeSdk();
    assert.throws(() => createStripeFacade(sdk).webhooks.constructEvent('body', 'sig'), RestrictedStripeOperationError);
    assert.equal(calls.length, 0);
  });

  test('operations that do not exist on the facade cannot be reached', () => {
    const facade = createStripeFacade(makeFakeSdk().sdk);
    for (const op of ['paymentIntents.create', 'paymentIntents.confirm', 'paymentIntents.update', 'paymentIntents.incrementAuthorization', 'checkout.sessions.list', 'customers', 'setupIntents', 'paymentMethods', 'refunds']) {
      assert.equal(resolveOp(facade, op), undefined, op);
    }
  });
});

describe('restricted Stripe facade: unknown caller-supplied parameter names are never echoed (finding 1)', () => {
  // Synthetic sensitive-looking names, used as PARAMETER NAMES (keys), not values.
  const names = {
    customerId: 'cus_SYNTHCUSTOMER4821',
    paymentIntentId: 'pi_SYNTHINTENT9934',
    credentialTest: ['sk', 'test', 'SYNTHCREDENTIAL77'].join('_'),
    credentialLive: ['rk', 'live', 'SYNTHCREDENTIAL88'].join('_'),
    customerName: 'Jane_Q_Customer',
    email: 'jane.synthetic@example.com',
    nested: 'mystery_nested_param_7731',
  };
  const PI = 'pi_1';
  const KEY = { idempotencyKey: 'k' };
  const placements = [];
  for (const [label, n] of Object.entries(names)) {
    placements.push(
      [`${label} as a top-level create parameter`, 'checkout.sessions.create', () => [{ ...PRODUCTION_CHECKOUT_PARAMS(), [n]: 'x' }, KEY]],
      [`${label} under payment_intent_data`, 'checkout.sessions.create', () => { const p = PRODUCTION_CHECKOUT_PARAMS(); p.payment_intent_data[n] = 'x'; return [p, KEY]; }],
      [`${label} under line_items[0].price_data.product_data`, 'checkout.sessions.create', () => { const p = PRODUCTION_CHECKOUT_PARAMS(); p.line_items[0].price_data.product_data[n] = 'x'; return [p, KEY]; }],
      [`${label} under metadata`, 'checkout.sessions.create', () => { const p = PRODUCTION_CHECKOUT_PARAMS(); p.metadata[n] = 'x'; return [p, KEY]; }],
      [`${label} as a create option`, 'checkout.sessions.create', () => [PRODUCTION_CHECKOUT_PARAMS(), { idempotencyKey: 'k', [n]: 'x' }]],
      [`${label} as a named line_items array property`, 'checkout.sessions.create', () => { const p = PRODUCTION_CHECKOUT_PARAMS(); p.line_items[n] = 'x'; return [p, KEY]; }],
      [`${label} as a capture parameter`, 'paymentIntents.capture', () => [PI, { amount_to_capture: 1, [n]: 'x' }, KEY]],
      [`${label} as a cancel parameter`, 'paymentIntents.cancel', () => [PI, { cancellation_reason: 'requested_by_customer', [n]: 'x' }, KEY]],
      [`${label} as a retrieve parameter`, 'paymentIntents.retrieve', () => [PI, { expand: ['latest_charge'], [n]: 'x' }]],
      [`${label} as a named expand array property`, 'paymentIntents.retrieve', () => { const e = ['latest_charge']; e[n] = 'x'; return [PI, { expand: e }]; }],
    );
  }
  for (const [label, op, args] of placements) {
    test(`${op}: ${label}: rejected, and neither message nor stack contains the name`, async () => {
      const { sdk, calls } = makeFakeSdk();
      await assert.rejects(resolveOp(createStripeFacade(sdk), op)(...args()), (e) => {
        assert.ok(e instanceof RestrictedStripeOperationError);
        for (const n of Object.values(names)) {
          assert.ok(!e.message.includes(n), `message contains "${n}": ${e.message}`);
          assert.ok(!String(e.stack).includes(n), `stack contains "${n}"`);
        }
        return true;
      });
      assert.equal(calls.length, 0, 'SDK not called');
    });
  }
  test('an invalid object id is never echoed, not even in part (exact static message)', async () => {
    const facade = createStripeFacade(makeFakeSdk().sdk);
    const ids = [names.customerId, names.email, names.credentialTest, names.customerName, 'cs_ok/../secret', `pi_${names.email}`];
    const ops = [['paymentIntents.retrieve'], ['paymentIntents.capture', { amount_to_capture: 1 }, KEY], ['paymentIntents.cancel'], ['checkout.sessions.retrieve'], ['checkout.sessions.expire']];
    for (const [op, ...rest] of ops) {
      for (const id of ids) {
        await assert.rejects(resolveOp(facade, op)(id, ...rest), (e) => {
          assert.equal(e.message, `Restricted Stripe operation refused: ${op} (invalid object id).`);
          return true;
        });
      }
    }
  });

  test('every guard message is built from static text only (fixed vocabulary)', async () => {
    const facade = createStripeFacade(makeFakeSdk().sdk);
    const seen = new Set();
    for (const [, op, args] of placements) await resolveOp(facade, op)(...args()).catch((e) => seen.add(e.message));
    for (const m of seen) assert.match(m, /^Restricted Stripe operation refused: [a-zA-Z.]+ \((params|options)[\w.[\]]* (contains an unexpected parameter|contains unexpected array properties)\)\.$/);
  });
});

describe('restricted Stripe facade: exact object and array structure (finding 2)', () => {
  const KEY = { idempotencyKey: 'k' };
  const withParams = (mutate) => { const p = PRODUCTION_CHECKOUT_PARAMS(); mutate(p); return p; };
  const sym = Symbol('hidden');
  const cases = [
    ['line_items with an extra named property', 'checkout.sessions.create', () => [withParams((p) => { p.line_items.extra = { price_data: {} }; }), KEY]],
    ['line_items with a symbol property', 'checkout.sessions.create', () => [withParams((p) => { p.line_items[sym] = 1; }), KEY]],
    ['line_items with a non-enumerable property', 'checkout.sessions.create', () => [withParams((p) => { Object.defineProperty(p.line_items, 'hidden', { value: 1, enumerable: false }); }), KEY]],
    ['line_items as a sparse array of length 1', 'checkout.sessions.create', () => [withParams((p) => { p.line_items = new Array(1); }), KEY]],
    ['line_items as an Array subclass', 'checkout.sessions.create', () => [withParams((p) => { class Items extends Array {} const a = new Items(); a.push(p.line_items[0]); p.line_items = a; }), KEY]],
    ['line_items element defined by a getter', 'checkout.sessions.create', () => [withParams((p) => { const item = p.line_items[0]; p.line_items = []; Object.defineProperty(p.line_items, '0', { get: () => item, enumerable: true, configurable: true }); }), KEY]],
    ['expand with an extra named property', 'paymentIntents.retrieve', () => { const e = ['latest_charge']; e.extra = 'customer'; return ['pi_1', { expand: e }]; }],
    ['expand with a symbol property', 'paymentIntents.retrieve', () => { const e = ['latest_charge']; e[sym] = 'customer'; return ['pi_1', { expand: e }]; }],
    ['expand with a hidden second index', 'paymentIntents.retrieve', () => { const e = ['latest_charge']; Object.defineProperty(e, '1', { value: 'customer', enumerable: false }); return ['pi_1', { expand: e }]; }],
    ['expand as a sparse array', 'paymentIntents.retrieve', () => ['pi_1', { expand: new Array(1) }]],
    ['object with a symbol key (top level)', 'checkout.sessions.create', () => [withParams((p) => { p[sym] = 'x'; }), KEY]],
    ['object with a non-enumerable extra key', 'checkout.sessions.create', () => [withParams((p) => { Object.defineProperty(p, 'customer', { value: 'cus_1', enumerable: false }); }), KEY]],
    ['allowed key made non-enumerable (would be dropped by the SDK encoder)', 'checkout.sessions.create', () => [withParams((p) => { Object.defineProperty(p.payment_intent_data, 'capture_method', { value: 'manual', enumerable: false }); }), KEY]],
    ['allowed key defined by a getter (could change after the check)', 'checkout.sessions.create', () => [withParams((p) => { let n = 0; Object.defineProperty(p.payment_intent_data, 'capture_method', { get: () => (n++ === 0 ? 'manual' : 'automatic'), enumerable: true }); }), KEY]],
    ['allowed key inherited from a prototype', 'checkout.sessions.create', () => [withParams((p) => { p.payment_intent_data = Object.assign(Object.create({ capture_method: 'manual' }), { metadata: p.payment_intent_data.metadata }); }), KEY]],
    ['options with a symbol key', 'paymentIntents.capture', () => ['pi_1', { amount_to_capture: 1 }, { idempotencyKey: 'k', [sym]: 1 }]],
    ['capture params with a getter amount', 'paymentIntents.capture', () => ['pi_1', Object.defineProperty({}, 'amount_to_capture', { get: () => 1, enumerable: true }), KEY]],
  ];
  for (const [name, op, args] of cases) {
    test(`${name}: rejected before the SDK is called`, async () => {
      const { sdk, calls } = makeFakeSdk();
      await assert.rejects(resolveOp(createStripeFacade(sdk), op)(...args()), RestrictedStripeOperationError);
      assert.equal(calls.length, 0, 'SDK was called');
    });
  }
  test('prototype pollution cannot supply a required parameter (own properties only)', async () => {
    // If Object.prototype were polluted, a missing capture_method would READ as 'manual' but would
    // not be sent by the SDK's encoder (own enumerable keys only), so Stripe would capture
    // automatically. The guard must require the property on the object itself.
    const p = PRODUCTION_CHECKOUT_PARAMS();
    delete p.payment_intent_data.capture_method;
    Object.prototype.capture_method = 'manual'; // eslint-disable-line no-extend-native
    try {
      const { sdk, calls } = makeFakeSdk();
      await assert.rejects(createStripeFacade(sdk).checkout.sessions.create(p, KEY), RestrictedStripeOperationError);
      assert.equal(calls.length, 0);
    } finally {
      delete Object.prototype.capture_method;
    }
  });

  test('every production call shape still passes (including arrays built normally and via JSON round-trip)', async () => {
    for (const shape of CALL_SHAPES) {
      for (const args of [shape.args(), JSON.parse(JSON.stringify(shape.args()))]) {
        const { sdk, calls } = makeFakeSdk();
        await resolveOp(createStripeFacade(sdk), shape.op)(...args);
        assert.equal(calls.length, 1, `${shape.op} from ${shape.site}`);
      }
    }
  });
});

describe('restricted Stripe facade: guard messages disclose nothing sensitive', () => {
  const secrets = [['sk', 'live', 'SUPERSECRET123'].join('_'), 'jane.customer@example.com', '4242424242424242', 'pi_SECRETPAYMENTINTENT', 'Jane Q Customer'];
  const attempts = [
    ['checkout.sessions.create', () => [{ ...PRODUCTION_CHECKOUT_PARAMS(), customer_email: secrets[1], metadata: { reference_id: 'RA-1', package: 'gold', note: secrets[4] } }, { idempotencyKey: secrets[0] }]],
    ['checkout.sessions.create', () => [{ ...PRODUCTION_CHECKOUT_PARAMS(), [secrets[1]]: 'x' }, { idempotencyKey: 'k' }]],
    ['paymentIntents.capture', () => [secrets[3], { amount_to_capture: secrets[2] }, { idempotencyKey: secrets[0] }]],
    ['paymentIntents.capture', () => ['pi_1', { amount_to_capture: secrets[2], card_number: secrets[2] }, { idempotencyKey: 'k' }]],
    ['paymentIntents.retrieve', () => [`cs_${secrets[0]}`]],
    ['checkout.sessions.retrieve', () => [secrets[3]]],
  ];
  for (const [op, args] of attempts) {
    test(`${op} rejection message contains no values, IDs, credentials or full parameters`, async () => {
      const facade = createStripeFacade(makeFakeSdk().sdk);
      await assert.rejects(resolveOp(facade, op)(...args()), (e) => {
        for (const s of secrets) assert.ok(!e.message.includes(s), `message leaked "${s}": ${e.message}`);
        for (const s of secrets) assert.ok(!String(e.stack).includes(s), 'stack leaked a value');
        assert.ok(!e.message.includes('{'), 'no serialized parameters');
        assert.ok(e.message.length < 200);
        return true;
      });
    });
  }
});

describe('webhook signature verification through the facade (real stripe-node, local only)', () => {
  const secret = 'whsec_offline_test_secret';
  const payload = JSON.stringify({ id: 'evt_test_1', object: 'event', livemode: false, type: 'payment_intent.canceled', data: { object: { id: 'pi_test_1' } } });
  const facade = createStripeFacade(new Stripe('sk_test_placeholderForOfflineTests'));
  const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });

  test('a correctly signed event is returned', () => {
    const event = facade.webhooks.constructEvent(Buffer.from(payload), header, secret);
    assert.equal(event.id, 'evt_test_1');
  });
  test('a tampered body is rejected with the SDK signature error', () => {
    assert.throws(() => facade.webhooks.constructEvent(Buffer.from(payload.replace('canceled', 'succeeded')), header, secret), (e) => e.type === 'StripeSignatureVerificationError');
  });
  test('a wrong secret is rejected', () => {
    assert.throws(() => facade.webhooks.constructEvent(Buffer.from(payload), header, 'whsec_other'), (e) => e.type === 'StripeSignatureVerificationError');
  });
  test('a missing signature header is rejected', () => {
    assert.throws(() => facade.webhooks.constructEvent(Buffer.from(payload), undefined, secret), (e) => e.type === 'StripeSignatureVerificationError');
  });
  test('an unsigned body is never returned', () => {
    assert.throws(() => facade.webhooks.constructEvent(Buffer.from(payload), 't=1,v1=00', secret));
  });
});
