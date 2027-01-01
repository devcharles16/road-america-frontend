// The four-step booking page (server/public/booking.html) in jsdom with its API
// stubbed: steps and progress, entries kept across Back/Edit, masked contact
// reuse, one save-and-authorize action, partial-failure recovery, duplicate-click
// protection, step analytics and the confirmation driven by backend status.
// Synthetic data only. Run: npm run test:confirmation
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';

const HTML = fs.readFileSync(new URL('../../server/public/booking.html', import.meta.url), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FUTURE = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);

const LOOKUP = {
  reference: 'RA-900123', vehicle: '2021 Honda CR-V', pickup: 'Atlanta, GA', delivery: 'Orlando, FL', transport: 'open', pickupWindow: 'asap_1_3',
  package: 'silver', total: 812.45, fee: 103.61, carrier: 708.84, goldOnly: false, eligiblePackages: ['silver', 'gold'],
  maskedEmail: 'c•••r@example.com', contactOnFile: { name: 'Chris R.', phone: '(•••) •••-0142' },
};

function load(url, handlers) {
  const requests = [];
  const virtualConsole = new VirtualConsole();
  const dom = new JSDOM(HTML, {
    url, runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole,
    beforeParse(window) {
      window.fetch = async (path, opts) => {
        const body = opts?.body ? JSON.parse(opts.body) : null;
        requests.push({ path, body });
        const h = handlers[path];
        const [status, json] = typeof h === 'function' ? await h(body, requests) : h || [200, {}];
        return { ok: status < 300, status, json: async () => json };
      };
      window.scrollTo = () => {};
      window.HTMLElement.prototype.scrollIntoView = () => {};
    },
  });
  const $ = (id) => dom.window.document.getElementById(id);
  const type = (id, v) => { const el = $(id); el.value = v; el.dispatchEvent(new dom.window.Event('input', { bubbles: true })); };
  const choose = (name, value) => { const r = dom.window.document.querySelector(`input[name="${name}"][value="${value}"]`); r.checked = true; r.dispatchEvent(new dom.window.Event('change', { bubbles: true })); };
  const shown = () => [1, 2, 3, 4].find((n) => !$('step' + n).hidden);
  const calls = (path) => requests.filter((r) => r.path === path);
  return { dom, requests, $, type, choose, shown, calls };
}

const FRESH = { '/book/api/lookup-by-token': [200, LOOKUP], '/book/api/booking-details-by-token': [200, { details: null, confirmedPackage: null }], '/book/api/confirm-by-token': [200, { ok: true }] };

async function toPickup(page) {
  await sleep(40);
  page.$('confirm').click();
  await sleep(40);
}
function fillPickup(page) {
  page.type('pickupAddress', '1200 Peachtree St NE'); page.type('pickupZip', '30309'); page.type('vehicleAvailableDate', FUTURE);
}
function fillDelivery(page) {
  page.type('deliveryAddress', '455 N Orange Ave'); page.type('deliveryZip', '32801');
}

test('step 1 shows the package, pricing and disclosures once; continuing confirms the package and opens pickup', async () => {
  const page = load('https://www.example.test/book/silver?token=abc.def&src=web', FRESH);
  await sleep(40);
  assert.equal(page.shown(), 1);
  assert.equal(page.$('progress').querySelector('[aria-current="step"]').dataset.step, '1');
  assert.equal(page.$('s1Pkg').contains(page.$('pkgCard')), true);
  assert.match(page.$('termsBox').textContent, /authorized for \$103\.61, not charged/);
  assert.match(page.$('termsBox').textContent, /You pay the carrier \$708\.84 directly at delivery/);
  assert.match(page.$('brokerFeeNote').textContent, /If you cancel after a carrier assignment is confirmed/);
  assert.equal(page.$('window').textContent, 'ASAP (1–3 days)');
  page.$('confirm').click();
  await sleep(40);
  assert.deepEqual(page.calls('/book/api/confirm-by-token')[0].body, { token: 'abc.def', package: 'silver', src: 'web' });
  assert.equal(page.shown(), 2);
  assert.equal(page.$('headline').textContent, 'Pickup details');
  assert.equal(page.$('switch').style.display, 'none', 'package can no longer be changed once confirmed');
});

test('pickup and delivery steps are each reported once (no personal data), however often they are visited', async () => {
  const page = load('https://www.example.test/book/gold?token=abc.def&src=email', FRESH);
  await toPickup(page);
  fillPickup(page);
  page.$('pickupNext').click(); await sleep(10);
  page.$('step3').querySelector('[data-back]').click(); await sleep(10);
  page.$('pickupNext').click(); await sleep(10);
  const steps = page.calls('/book/api/booking-step-by-token').map((r) => r.body);
  assert.deepEqual(steps, [
    { token: 'abc.def', step: 'pickup', package: 'gold', src: 'email' },
    { token: 'abc.def', step: 'delivery', package: 'gold', src: 'email' },
  ]);
});

test('Back and Edit keep every entry; a step cannot be skipped with missing required fields', async () => {
  const page = load('https://www.example.test/book/silver?token=abc.def', FRESH);
  await toPickup(page);
  page.$('pickupNext').click(); await sleep(10);
  assert.equal(page.shown(), 2, 'blocked on missing fields');
  assert.equal(page.$('pickupAddress').classList.contains('field-error'), true);
  fillPickup(page);
  page.$('pickupNext').click(); await sleep(10);
  assert.equal(page.shown(), 3);
  fillDelivery(page);
  page.$('deliveryNext').click(); await sleep(10);
  assert.equal(page.shown(), 4);
  page.dom.window.document.querySelector('[data-edit="2"]').click(); await sleep(10);
  assert.equal(page.shown(), 2);
  assert.equal(page.$('pickupAddress').value, '1200 Peachtree St NE');
  page.$('step2').querySelector('[data-back]').click(); await sleep(10);
  assert.equal(page.shown(), 1);
  assert.equal(page.$('deliveryAddress').value, '455 N Orange Ave');
});

test('"I am the contact" shows only the masked contact and asks the server to fill it in', async () => {
  let submitted;
  const page = load('https://www.example.test/book/silver?token=abc.def', {
    ...FRESH,
    '/book/api/submit-details-by-token': (b) => { submitted = b; return [200, { ok: true, status: 'ready_for_payment', readyForPayment: true, pendingCustomerConfirmation: false }]; },
    '/book/api/create-checkout-session-by-token': [200, { url: 'https://checkout.invalid/session' }],
  });
  await toPickup(page);
  assert.match(page.$('pickupSelfText').textContent, /Chris R\., \(•••\) •••-0142/);
  assert.equal(page.$('pickupContactFields').hidden, true);
  fillPickup(page); page.$('pickupNext').click(); await sleep(10);
  assert.equal(page.dom.window.document.querySelector('input[name="deliveryContact"]:checked').value, 'same');
  fillDelivery(page); page.$('deliveryNext').click(); await sleep(10);
  assert.match(page.$('sumPickup').textContent, /Contact: You \(Chris R\., \(•••\) •••-0142\)/);
  assert.match(page.$('sumDelivery').textContent, /Contact: Same as pickup/);
  page.$('termsAccepted').checked = true;
  page.$('payBtn').click(); await sleep(40);
  assert.equal(submitted.pickupContactSelf, true);
  assert.equal(submitted.pickupContactName, '');
  assert.equal(submitted.deliveryContactSelf, true);
  assert.equal(submitted.deliveryAddress, '455 N Orange Ave', 'delivery address is never the pickup address');
});

test('"Same contact as pickup" copies a typed pickup contact only, never the address', async () => {
  let submitted;
  const page = load('https://www.example.test/book/silver?token=abc.def', {
    ...FRESH,
    '/book/api/submit-details-by-token': (b) => { submitted = b; return [200, { ok: true, status: 'ready_for_payment', readyForPayment: true }]; },
    '/book/api/create-checkout-session-by-token': [200, { url: 'https://checkout.invalid/session' }],
  });
  await toPickup(page);
  page.choose('pickupContact', 'other');
  assert.equal(page.$('pickupContactFields').hidden, false);
  page.type('pickupContactName', 'Dana Example'); page.type('pickupContactPhone', '4045550188');
  fillPickup(page); page.$('pickupNext').click(); await sleep(10);
  fillDelivery(page); page.$('deliveryNext').click(); await sleep(10);
  page.$('termsAccepted').checked = true;
  page.$('payBtn').click(); await sleep(40);
  assert.equal(submitted.pickupContactSelf, false);
  assert.equal(submitted.deliveryContactSelf, false);
  assert.equal(submitted.deliveryContactName, 'Dana Example');
  assert.equal(submitted.deliveryContactPhone, '4045550188');
  assert.equal(submitted.deliveryAddress, '455 N Orange Ave');
  assert.equal(submitted.deliveryZip, '32801');
});

test('no usable contact on file: no "I am the contact" options, contact fields required', async () => {
  const page = load('https://www.example.test/book/silver?token=abc.def', { ...FRESH, '/book/api/lookup-by-token': [200, { ...LOOKUP, contactOnFile: null }] });
  await toPickup(page);
  assert.equal(page.$('pickupSelfOpt'), null);
  assert.equal(page.$('deliverySelfOpt'), null);
  assert.equal(page.$('pickupContactFields').hidden, false);
  fillPickup(page); page.$('pickupNext').click(); await sleep(10);
  assert.equal(page.shown(), 2);
  assert.equal(page.$('pickupContactName').classList.contains('field-error'), true);
});

test('one action saves the details and opens Stripe; a double click sends one request of each', async () => {
  const page = load('https://www.example.test/book/silver?token=abc.def&src=web', {
    ...FRESH,
    '/book/api/submit-details-by-token': async () => { await sleep(30); return [200, { ok: true, status: 'ready_for_payment', readyForPayment: true }]; },
    '/book/api/create-checkout-session-by-token': [200, { url: 'https://checkout.invalid/session' }],
  });
  await toPickup(page);
  fillPickup(page); page.$('pickupNext').click(); await sleep(10);
  fillDelivery(page); page.$('deliveryNext').click(); await sleep(10);
  page.$('payBtn').click(); await sleep(10);
  assert.equal(page.calls('/book/api/submit-details-by-token').length, 0, 'terms must be accepted first');
  assert.equal(page.$('termsAccepted').classList.contains('field-error'), true);
  page.$('termsAccepted').checked = true;
  page.$('payBtn').click(); page.$('payBtn').click(); page.$('payBtn').click();
  await sleep(80);
  assert.equal(page.calls('/book/api/submit-details-by-token').length, 1);
  assert.equal(page.calls('/book/api/create-checkout-session-by-token').length, 1);
  assert.deepEqual(page.calls('/book/api/create-checkout-session-by-token')[0].body, { token: 'abc.def', acceptedAmountCents: 10361, src: 'web' });
});

test('details saved but Stripe cannot be opened: details stay saved and a retry only restarts the authorization', async () => {
  let checkoutAttempts = 0;
  const page = load('https://www.example.test/book/silver?token=abc.def', {
    ...FRESH,
    '/book/api/submit-details-by-token': [200, { ok: true, status: 'ready_for_payment', readyForPayment: true }],
    '/book/api/create-checkout-session-by-token': () => (++checkoutAttempts === 1 ? [500, { error: 'Unable to start payment authorization right now.' }] : [200, { url: 'https://checkout.invalid/session' }]),
  });
  await toPickup(page);
  fillPickup(page); page.$('pickupNext').click(); await sleep(10);
  fillDelivery(page); page.$('deliveryNext').click(); await sleep(10);
  page.$('termsAccepted').checked = true;
  page.$('payBtn').click(); await sleep(40);
  assert.match(page.$('detailsBanner').textContent, /Your booking details are saved\. Unable to start payment authorization right now\. Please try again\./);
  assert.match(page.$('payBtn').textContent, /Try secure authorization again/);
  assert.equal(page.$('payBtn').disabled, false);
  page.$('payBtn').click(); await sleep(40);
  assert.equal(page.calls('/book/api/submit-details-by-token').length, 1, 'details not saved twice');
  assert.equal(page.calls('/book/api/create-checkout-session-by-token').length, 2);
});

test('details that need staff review never reach Stripe', async () => {
  const page = load('https://www.example.test/book/silver?token=abc.def', {
    ...FRESH,
    '/book/api/submit-details-by-token': [200, { ok: true, status: 'review_required', readyForPayment: false, reviewRequired: true }],
  });
  await toPickup(page);
  fillPickup(page); page.$('pickupNext').click(); await sleep(10);
  fillDelivery(page); page.$('deliveryNext').click(); await sleep(10);
  page.$('termsAccepted').checked = true;
  page.$('payBtn').click(); await sleep(40);
  assert.match(page.$('detailsBanner').textContent, /Our team is reviewing the changes/);
  assert.equal(page.calls('/book/api/create-checkout-session-by-token').length, 0);
});

test('a server field error returns the customer to the step with that field', async () => {
  const page = load('https://www.example.test/book/silver?token=abc.def', {
    ...FRESH,
    '/book/api/submit-details-by-token': [400, { error: 'deliveryZip does not match the delivery state.' }],
  });
  await toPickup(page);
  fillPickup(page); page.$('pickupNext').click(); await sleep(10);
  fillDelivery(page); page.$('deliveryNext').click(); await sleep(10);
  page.$('termsAccepted').checked = true;
  page.$('payBtn').click(); await sleep(40);
  assert.equal(page.shown(), 3);
  assert.equal(page.$('deliveryZip').classList.contains('field-error'), true);
});

const SAVED = {
  pickup_address: '1200 Peachtree St NE', pickup_unit: null, pickup_city: 'Atlanta', pickup_state: 'GA', pickup_zip: '30309', pickup_contact_name: null, pickup_contact_phone: null, pickup_contact_self: true,
  delivery_address: '455 N Orange Ave', delivery_unit: null, delivery_city: 'Orlando', delivery_state: 'FL', delivery_zip: '32801', delivery_contact_name: null, delivery_contact_phone: null, delivery_contact_self: true,
  vehicle_available_date: FUTURE, special_instructions: null, status: 'ready_for_payment', revision: 1, pending_customer_confirmation: false,
};

test('returning customer resumes at review with entries restored; unchanged details go straight to authorization', async () => {
  const page = load('https://www.example.test/book/silver?token=abc.def', {
    ...FRESH,
    '/book/api/booking-details-by-token': [200, { details: SAVED, confirmedPackage: 'silver' }],
    '/book/api/create-checkout-session-by-token': [200, { url: 'https://checkout.invalid/session' }],
  });
  await sleep(60);
  assert.equal(page.shown(), 4);
  assert.equal(page.dom.window.document.querySelector('input[name="pickupContact"]:checked').value, 'self');
  assert.equal(page.dom.window.document.querySelector('input[name="deliveryContact"]:checked').value, 'same');
  assert.match(page.$('sumPickup').textContent, /1200 Peachtree St NE, Atlanta, GA 30309/);
  page.$('payBtn').click(); await sleep(40);
  assert.equal(page.calls('/book/api/submit-details-by-token').length, 0);
  assert.equal(page.calls('/book/api/create-checkout-session-by-token').length, 1);
});

test('package confirmed earlier without details: resumes at the pickup step', async () => {
  const page = load('https://www.example.test/book/gold?token=abc.def', { ...FRESH, '/book/api/booking-details-by-token': [200, { details: null, confirmedPackage: 'gold' }] });
  await sleep(60);
  assert.equal(page.shown(), 2);
});

const LOCKED = { ...SAVED, status: 'payment_authorized' };

test('authorized booking: the approved confirmation, with the timeline at carrier matching', async () => {
  const page = load('https://www.example.test/book/silver?token=abc.def', {
    ...FRESH,
    '/book/api/booking-details-by-token': [200, { details: LOCKED, confirmedPackage: 'silver' }],
    '/book/api/payment-status-by-token': [200, { authorization: { status: 'authorized', package: 'silver', amount_cents: 10361 }, milestone: null }],
  });
  await sleep(80);
  assert.equal(page.$('confirmView').style.display, 'block');
  assert.equal(page.$('booking').style.display, 'none');
  assert.equal(page.$('headline').textContent, 'Your booking has been received!');
  assert.equal(page.$('confLead').textContent, 'Your card has been authorized. You have not been charged.');
  assert.equal(page.$('confText').textContent, "We're now working to match your vehicle with a carrier. We'll notify you as soon as your carrier assignment is confirmed.");
  const items = [...page.$('timeline').children].map((li) => [li.querySelector('b').textContent, li.className]);
  assert.deepEqual(items, [
    ['Booking received', 'done'], ['Card authorized', 'done'], ['Matching your vehicle with a carrier', 'now'],
    ['Carrier assignment confirmed', ''], ['Picked up and in transit', ''], ['Delivered', ''],
  ]);
  assert.equal(page.$('confAmount').textContent, '$103.61 (not charged)');
  assert.equal(page.$('confCarrier').textContent, '$708.84 to the carrier');
  assert.equal(page.$('trackLink').getAttribute('href'), 'https://roadamericatransport.com/track?referenceId=RA-900123');
});

test('charged after carrier assignment: never says "not charged"', async () => {
  const page = load('https://www.example.test/book/gold?token=abc.def', {
    ...FRESH,
    '/book/api/lookup-by-token': [200, { ...LOOKUP, package: 'gold', total: 1096.19, fee: 1096.19, carrier: 0 }],
    '/book/api/booking-details-by-token': [200, { details: LOCKED, confirmedPackage: 'gold' }],
    '/book/api/payment-status-by-token': [200, { authorization: { status: 'captured', package: 'gold', amount_cents: 109619 }, milestone: 'carrier_assigned' }],
  });
  await sleep(80);
  assert.equal(page.$('headline').textContent, 'Your carrier assignment is confirmed.');
  assert.equal(page.$('confLead').textContent, 'Your card has been charged $1,096.19.');
  assert.doesNotMatch(page.$('confirmView').textContent, /not charged|You have not been charged/);
  const now = page.$('timeline').querySelector('.now b').textContent;
  assert.equal(now, 'Picked up and in transit');
  assert.equal(page.$('confCarrierRow').style.display, 'none');
});

test('finalized details without a confirmed card hold: no confirmation is shown', async () => {
  const page = load('https://www.example.test/book/silver?token=abc.def', {
    ...FRESH,
    '/book/api/booking-details-by-token': [200, { details: LOCKED, confirmedPackage: 'silver' }],
    '/book/api/payment-status-by-token': [200, { authorization: { status: 'pending' }, milestone: null }],
  });
  await sleep(80);
  assert.notEqual(page.$('confirmView').style.display, 'block');
  assert.equal(page.shown(), 4);
  assert.match(page.$('detailsBanner').textContent, /finalized/);
  assert.equal(page.$('payBtn').disabled, true);
});

test('returning from Stripe: the confirmation only after the server confirms the authorization', async () => {
  let polls = 0;
  const page = load('https://www.example.test/book/silver?token=abc.def&payment=success', {
    ...FRESH,
    '/book/api/booking-details-by-token': [200, { details: SAVED, confirmedPackage: 'silver' }],
    '/book/api/payment-status-by-token': () => (++polls < 2 ? [200, { authorization: { status: 'pending' } }] : [200, { authorization: { status: 'authorized', amount_cents: 10361 }, milestone: null }]),
  });
  await sleep(1700);
  assert.notEqual(page.$('confirmView').style.display, 'block', 'not yet confirmed by the server');
  await sleep(1700);
  assert.equal(page.$('confirmView').style.display, 'block');
  assert.equal(page.$('headline').textContent, 'Your booking has been received!');
});
