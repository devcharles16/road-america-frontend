// RA-01 Phase 2B unit tests: expiry reasons, checkout idempotency keys, and the HubSpot ticket
// lookup's log messages. No network: fetch is replaced by a recording stub, and the HubSpot
// token is a placeholder.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { isExpiryCancellationReason, STRIPE_EXPIRY_CANCELLATION_REASONS } from '../authorizationExpiry.js';
import { buildCheckoutIdempotencyKey, isCheckoutIdempotencyConflict } from '../packagePricing.js';
import {
  syncCardHoldStatusToHubspot,
  syncSelectedPackageToHubspot,
  syncBookingDetailsToHubspot,
  findUniqueTicketIdForReference,
  resolveTicketId,
} from '../hubspotTickets.js';

describe('isExpiryCancellationReason', () => {
  test('Stripe-generated expiry reasons', () => {
    assert.equal(isExpiryCancellationReason('expired'), true);
    assert.equal(isExpiryCancellationReason('automatic'), true);
    assert.deepEqual([...STRIPE_EXPIRY_CANCELLATION_REASONS], ['automatic', 'expired']);
  });
  test('releases and everything else are not expiries', () => {
    for (const r of ['requested_by_customer', 'duplicate', 'fraudulent', 'abandoned', 'failed_invoice', 'void_invoice', 'EXPIRED', ' expired', '', null, undefined, 0, {}]) {
      assert.equal(isExpiryCancellationReason(r), false, String(r));
    }
  });
});

describe('buildCheckoutIdempotencyKey with an attempt identifier', () => {
  const base = { referenceId: 'RA-900317', pkg: 'silver', amountCents: 5181 };
  test('first attempt (no concluded attempt yet)', () => {
    assert.equal(buildCheckoutIdempotencyKey(base), 'checkout_RA-900317_silver_5181_after_none');
    assert.equal(buildCheckoutIdempotencyKey({ ...base, priorAttemptId: null }), 'checkout_RA-900317_silver_5181_after_none');
  });
  test('same attempt = same key (retries reuse one Checkout Session)', () => {
    assert.equal(buildCheckoutIdempotencyKey({ ...base, priorAttemptId: 42 }), buildCheckoutIdempotencyKey({ ...base, priorAttemptId: 42 }));
  });
  test('a later attempt gets a different key even with the same amount', () => {
    const keys = [null, 41, 42, 43].map((priorAttemptId) => buildCheckoutIdempotencyKey({ ...base, priorAttemptId }));
    assert.equal(new Set(keys).size, 4);
  });
  test('amount, package and reference still change the key', () => {
    const k = buildCheckoutIdempotencyKey({ ...base, priorAttemptId: 7 });
    assert.notEqual(k, buildCheckoutIdempotencyKey({ ...base, priorAttemptId: 7, amountCents: 6000 }));
    assert.notEqual(k, buildCheckoutIdempotencyKey({ ...base, priorAttemptId: 7, pkg: 'gold' }));
    assert.notEqual(k, buildCheckoutIdempotencyKey({ ...base, priorAttemptId: 7, referenceId: 'RA-900318' }));
  });
  test('ids cannot collide with the first-attempt marker or each other', () => {
    assert.notEqual(buildCheckoutIdempotencyKey({ ...base, priorAttemptId: 1 }), buildCheckoutIdempotencyKey({ ...base, priorAttemptId: 11 }));
    assert.ok(buildCheckoutIdempotencyKey({ ...base, priorAttemptId: 1 }).length < 255, 'within Stripe key length');
  });
});

describe('isCheckoutIdempotencyConflict', () => {
  test('parameter mismatch and key-in-use are conflicts', () => {
    assert.equal(isCheckoutIdempotencyConflict({ type: 'StripeIdempotencyError' }), true);
    assert.equal(isCheckoutIdempotencyConflict({ type: 'StripeInvalidRequestError', rawType: 'idempotency_error' }), true);
    assert.equal(isCheckoutIdempotencyConflict({ type: 'StripeAPIError', code: 'idempotency_key_in_use' }), true);
  });
  test('other Stripe errors are not', () => {
    for (const e of [{ type: 'StripeInvalidRequestError', code: 'parameter_invalid' }, { type: 'StripeConnectionError' }, new Error('x'), null, undefined]) {
      assert.equal(isCheckoutIdempotencyConflict(e), false);
    }
  });
});

describe('HubSpot ticket lookup logging names the actual operation', () => {
  const realFetch = globalThis.fetch;
  const realError = console.error;
  let matches = 0;
  let requests = [];
  let errors = [];
  beforeEach(() => {
    process.env.HUBSPOT_PRIVATE_APP_TOKEN = 'placeholder-token-test-only';
    requests = []; errors = [];
    console.error = (...a) => { errors.push(a.map(String).join(' ')); };
    globalThis.fetch = async (url, opts = {}) => {
      requests.push({ url: String(url), method: opts.method || 'GET' });
      if (String(url).endsWith('/tickets/search')) {
        const results = Array.from({ length: matches }, (_, i) => ({ id: `90${i}`, properties: { quote_number: 'RA-900317' } }));
        return new Response(JSON.stringify({ results }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    console.error = realError;
    delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;
  });

  const patches = () => requests.filter((r) => r.method === 'PATCH');
  const bookingFields = {
    pickupContactName: 'Private Person', pickupContactPhone: '(555) 010-0000', pickupAddress: '1 Example Way',
    pickupCity: 'Exampleton', pickupState: 'FL', pickupZip: '00000', deliveryContactName: 'Other Person',
    deliveryContactPhone: '(555) 010-0001', deliveryAddress: '2 Example Way', deliveryCity: 'Sampleville',
    deliveryState: 'FL', deliveryZip: '00001', vehicleAvailableDate: '2027-01-07', specialInstructions: 'Gate code 1234',
  };

  for (const n of [0, 2]) {
    test(`${n} matching tickets: each sync logs its own operation and writes nothing`, async () => {
      matches = n;
      await syncCardHoldStatusToHubspot('RA-900317', 'Not Authorized');
      await syncSelectedPackageToHubspot('RA-900317', 'silver');
      await syncBookingDetailsToHubspot('RA-900317', bookingFields);
      assert.deepEqual(errors, [
        `HubSpot ticket lookup for RA-900317 returned ${n} tickets; expected exactly 1. Skipping Customer Card Hold Status sync.`,
        `HubSpot ticket lookup for RA-900317 returned ${n} tickets; expected exactly 1. Skipping Selected Package sync.`,
        `HubSpot ticket lookup for RA-900317 returned ${n} tickets; expected exactly 1. Skipping Booking Details sync.`,
      ]);
      assert.equal(patches().length, 0, 'never writes when the ticket is not unique');
      const text = errors.join('\n');
      for (const secret of ['Private Person', '(555) 010-0000', '1 Example Way', 'Gate code 1234', 'placeholder-token-test-only']) {
        assert.ok(!text.includes(secret), `log must not contain ${secret}`);
      }
    });
  }

  test('other callers are labelled too (cancellation, capture/tracking resolution)', async () => {
    matches = 0;
    assert.equal(await findUniqueTicketIdForReference('RA-900317'), null);
    assert.equal(await resolveTicketId('RA-900317', null, 'Website Tracking Status sync'), null);
    assert.equal(await resolveTicketId('RA-900317', null), null);
    assert.deepEqual(errors.map((e) => e.replace(/^.*Skipping /, '')), [
      'cancellation ticket update.', 'Website Tracking Status sync.', 'HubSpot ticket update.',
    ]);
    assert.ok(errors.every((e) => !e.includes('Selected Package')), 'no longer misreported as Selected Package');
  });

  test('exactly one matching ticket: the write goes ahead and nothing is logged', async () => {
    matches = 1;
    await syncCardHoldStatusToHubspot('RA-900317', 'Not Authorized');
    await syncBookingDetailsToHubspot('RA-900317', bookingFields);
    assert.equal(patches().length, 2);
    assert.deepEqual(errors, []);
  });
});
