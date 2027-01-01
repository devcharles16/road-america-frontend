// The real booking page (server/public/booking.html) in jsdom, with its API
// stubbed: Gold-only handling and the analytics source it sends.
// Run: npm run test:confirmation
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';

const HTML = fs.readFileSync(new URL('../../server/public/booking.html', import.meta.url), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function load(url, respond) {
  const requests = [];
  const virtualConsole = new VirtualConsole();
  const dom = new JSDOM(HTML, {
    url, runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole,
    beforeParse(window) {
      window.fetch = async (path, opts) => {
        const body = opts?.body ? JSON.parse(opts.body) : null;
        requests.push({ path, body });
        const [status, json] = respond(path, body);
        return { ok: status < 300, status, json: async () => json };
      };
      window.scrollTo = () => {};
    },
  });
  return { dom, requests, $: (id) => dom.window.document.getElementById(id) };
}

const GOLD_ONLY = { goldOnly: true, eligiblePackages: ['gold'], error: 'Silver is not available for shipments to the U.S. Virgin Islands. Please continue with the Gold All-Inclusive option.' };
const LOOKUP = { reference: 'RA-200001', vehicle: '2020 Toyota Camry', pickup: 'Atlanta, GA', delivery: 'Charlotte Amalie, VI', transport: 'Open', pickupWindow: 'Soon', package: 'gold', total: 2100, fee: 2100, carrier: 0, goldOnly: true, eligiblePackages: ['gold'] };

test('Silver link on a Gold-only quote: the server\'s message and a link to Gold with the same link parameters', async () => {
  const { requests, $ } = load('https://www.example.test/book/silver?token=abc.def&src=email', (path) =>
    path === '/book/api/lookup-by-token' ? [409, GOLD_ONLY] : [200, {}]);
  await sleep(50);
  assert.equal(requests[0].path, '/book/api/lookup-by-token');
  assert.deepEqual(requests[0].body, { token: 'abc.def', package: 'silver', src: 'email' });
  const message = $('message');
  assert.match(message.textContent, /Silver is not available/);
  const link = message.querySelector('a');
  assert.equal(link.textContent, 'Continue with Gold All-Inclusive');
  assert.equal(link.getAttribute('href'), '/book/gold?token=abc.def&src=email');
  assert.equal($('booking').style.display === 'grid', false, 'no Silver booking form');
});

test('Gold-only quote on the Gold page: booking shown without "Change package"', async () => {
  const { $ } = load('https://www.example.test/book/gold?token=abc.def&src=web', (path) => {
    if (path === '/book/api/lookup-by-token') return [200, LOOKUP];
    if (path === '/book/api/booking-details-by-token') return [200, { details: null, confirmedPackage: null }];
    return [200, {}];
  });
  await sleep(50);
  assert.equal($('booking').style.display, 'grid');
  assert.equal($('switch').style.display, 'none');
});

test('mainland quote keeps "Change package"', async () => {
  const { $ } = load('https://www.example.test/book/gold?token=abc.def', (path) => {
    if (path === '/book/api/lookup-by-token') return [200, { ...LOOKUP, delivery: 'Tampa, FL', goldOnly: false, eligiblePackages: ['silver', 'gold'] }];
    if (path === '/book/api/booking-details-by-token') return [200, { details: null, confirmedPackage: null }];
    return [200, {}];
  });
  await sleep(50);
  assert.notEqual($('switch').style.display, 'none');
});

test('shipment notifications: the masked address and support contacts are shown before booking', async () => {
  const { $ } = load('https://www.example.test/book/gold?token=abc.def&src=web', (path) => {
    if (path === '/book/api/lookup-by-token') return [200, { ...LOOKUP, maskedEmail: 'j•••h@gmail.com' }];
    if (path === '/book/api/booking-details-by-token') return [200, { details: null, confirmedPackage: null }];
    return [200, {}];
  });
  await sleep(50);
  assert.equal($('notifyBox').style.display, 'block');
  assert.match($('notifyBox').textContent, /We'll send your booking confirmation and shipment updates to j•••h@gmail\.com\./);
  assert.match($('notifyBox').textContent, /Incorrect email address\? Contact us or call \(754\) 600-5772 for assistance\./);
  const links = [...$('notifyBox').querySelectorAll('a')].map((a) => a.getAttribute('href'));
  assert.deepEqual(links, ['mailto:info@roadamericatransport.com', 'tel:+17546005772']);
  assert.equal($('notifyBox').querySelector('input'), null, 'no email editing');
});

test('shipment notifications stay hidden when no address is on file', async () => {
  const { $ } = load('https://www.example.test/book/gold?token=abc.def', (path) => {
    if (path === '/book/api/lookup-by-token') return [200, LOOKUP];
    if (path === '/book/api/booking-details-by-token') return [200, { details: null, confirmedPackage: null }];
    return [200, {}];
  });
  await sleep(50);
  assert.equal($('notifyBox').style.display, 'none');
});

test('U.S. Virgin Islands booking page: one total price, no breakdown or fee details; authorization amount shown', async () => {
  const { $ } = load('https://www.example.test/book/gold?token=abc.def&src=web', (path) => {
    if (path === '/book/api/lookup-by-token') return [200, LOOKUP];
    if (path === '/book/api/booking-details-by-token') return [200, { details: null, confirmedPackage: null }];
    return [200, {}];
  });
  await sleep(50);
  for (const id of ['total', 'carrier']) assert.equal($(id).closest('.price-row').style.display, 'none', id);
  assert.equal($('brokerFeeNote').style.display, 'none');
  assert.equal($('highlightLabel').textContent, 'Total transportation price (authorized at booking)');
  assert.equal($('highlightAmount').textContent, '$2,100.00');
});

test('mainland booking page keeps the full Silver/Gold breakdown', async () => {
  const { $ } = load('https://www.example.test/book/gold?token=abc.def', (path) => {
    if (path === '/book/api/lookup-by-token') return [200, { ...LOOKUP, delivery: 'Tampa, FL', goldOnly: false, eligiblePackages: ['silver', 'gold'] }];
    if (path === '/book/api/booking-details-by-token') return [200, { details: null, confirmedPackage: null }];
    return [200, {}];
  });
  await sleep(50);
  for (const id of ['total', 'carrier']) assert.notEqual($(id).closest('.price-row').style.display, 'none', id);
  assert.notEqual($('brokerFeeNote').style.display, 'none');
  // The authorization amount is shown once, highlighted (no duplicate fee row).
  assert.equal($('highlightAmount').textContent, '$2,100.00');
  assert.equal($('fee'), null);
});

// Customer-facing labels for stored values (display only; the stored values are unchanged).
async function shownLabels(transport, pickupWindow) {
  const { $ } = load('https://www.example.test/book/gold?token=abc.def', (path) => {
    if (path === '/book/api/lookup-by-token') return [200, { ...LOOKUP, delivery: 'Tampa, FL', goldOnly: false, eligiblePackages: ['silver', 'gold'], transport, pickupWindow }];
    if (path === '/book/api/booking-details-by-token') return [200, { details: null, confirmedPackage: null }];
    return [200, {}];
  });
  await sleep(50);
  return [$('transport').textContent, $('window').textContent];
}

test('booking summary shows friendly transport and pickup window labels, never raw values', async () => {
  assert.deepEqual(await shownLabels('open', 'asap_1_3'), ['Open carrier', 'ASAP (1–3 days)']);
  assert.deepEqual(await shownLabels('enclosed', 'this_week'), ['Enclosed carrier', 'This week']);
  assert.deepEqual(await shownLabels('Open', 'next_1_2_weeks'), ['Open carrier', 'Next 1–2 weeks']);
  assert.deepEqual(await shownLabels('Open transport', 'flexible'), ['Open carrier', 'Flexible / No rush']);
});

test('booking summary: missing values keep their existing placeholders; an unknown value is shown as given', async () => {
  assert.deepEqual(await shownLabels('', ''), ['—', 'To be confirmed']);
  assert.deepEqual(await shownLabels(null, null), ['—', 'To be confirmed']);
  assert.deepEqual(await shownLabels('Flatbed', 'Soon'), ['Flatbed', 'Soon']);
});

test('branded header shows the route, vehicle, transport and quote reference once the quote loads', async () => {
  const { $ } = load('https://www.example.test/book/gold?token=abc.def', (path) => {
    if (path === '/book/api/lookup-by-token') return [200, { ...LOOKUP, delivery: 'Tampa, FL', goldOnly: false, eligiblePackages: ['silver', 'gold'], transport: 'open' }];
    if (path === '/book/api/booking-details-by-token') return [200, { details: null, confirmedPackage: null }];
    return [200, {}];
  });
  await sleep(50);
  assert.equal($('ctxRoute').textContent, 'Atlanta, GA → Tampa, FL');
  assert.equal($('ctxVehicle').textContent, '2020 Toyota Camry · Open carrier');
  assert.equal($('refTop').textContent, 'RA-200001');
});
