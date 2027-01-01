// The quote confirmation screen in a simulated browser (React 19 + jsdom).
// The real QuoteSuccessModal, panel and polling hook run against a fake
// /api/quote-status. Polling intervals are scaled down (5 s → 20 ms etc.) at
// bundle time so the schedule can be exercised quickly. Nothing external is
// contacted. Run: npm run test:confirmation
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const API = 'https://api.test';
let mount, tmpDir, dom, view, server;

// Scaled schedule: 20 ms fast, 40 ms slow, fast phase 200 ms, timeout 600 ms.
const POLLING_SRC = fs.readFileSync(path.join(root, 'src/lib/quoteStatusPolling.ts'), 'utf8')
  .replace('FAST_INTERVAL_MS = 5_000', 'FAST_INTERVAL_MS = 20')
  .replace('FAST_PHASE_MS = 2 * 60_000', 'FAST_PHASE_MS = 200')
  .replace('SLOW_INTERVAL_MS = 10_000', 'SLOW_INTERVAL_MS = 40')
  .replace('TIMEOUT_MS = 10 * 60_000', 'TIMEOUT_MS = 600');

const APPROVED = {
  state: 'approved', reference: 'RA-300001', vehicle: '2020 Toyota Camry', pickup: 'Atlanta, GA', delivery: 'Tampa, FL', transportType: 'Open', goldOnly: false,
  options: [
    { package: 'silver', total: 412.31, payableToRoadAmerica: 61.24, payableToCarrierAtDelivery: 351.07, bookingUrl: 'https://www.example.test/book/silver?token=t&src=web' },
    { package: 'gold', total: 598, payableToRoadAmerica: 598, payableToCarrierAtDelivery: 0, bookingUrl: 'https://www.example.test/book/gold?token=t&src=web' },
  ],
};

function fakeServer() {
  const s = { calls: [], beacons: [], responses: [], fallback: { status: 200, body: { state: 'in_progress', reference: 'RA-300001' } } };
  s.fetch = async (url, opts) => {
    if (url === `${API}/api/journey/events`) {
      // jsdom has no sendBeacon, so the journey client falls back to a keepalive fetch.
      assert.equal(opts.keepalive, true);
      assert.match(opts.headers['Content-Type'], /^text\/plain/);
      s.beacons.push(...JSON.parse(opts.body).events.map((e) => ({ ...e, token: JSON.parse(opts.body).statusToken })));
      return new Response(null, { status: 204 });
    }
    assert.equal(url, `${API}/api/quote-status`);
    s.calls.push(JSON.parse(opts.body));
    const next = s.responses.length ? s.responses.shift() : s.fallback;
    if (next === 'network') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(next.body), { status: next.status });
  };
  return s;
}

before(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://app.test/quote', pretendToBeVisual: true });
  for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'SVGElement', 'Node', 'Event', 'KeyboardEvent', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle']) {
    Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'confirmation-test-'));
  const outfile = path.join(tmpDir, 'confirmation.bundle.mjs');
  await esbuild.build({
    entryPoints: [path.join(here, 'entry.jsx')],
    bundle: true, format: 'esm', platform: 'browser', outfile, jsx: 'automatic',
    nodePaths: [path.join(root, 'node_modules')],
    define: { 'process.env.NODE_ENV': '"development"' },
    logLevel: 'warning',
    loader: { '.css': 'empty', '.avif': 'empty', '.webp': 'empty' },
    plugins: [{
      name: 'confirmation-test-stubs',
      setup(b) {
        b.onResolve({ filter: /config\/api$/ }, () => ({ path: 'api-config', namespace: 'stub' }));
        b.onLoad({ filter: /^api-config$/, namespace: 'stub' }, () => ({ contents: `export const API_BASE_URL = ${JSON.stringify(API)};`, loader: 'js' }));
        b.onLoad({ filter: /quoteStatusPolling\.ts$/ }, () => ({ contents: POLLING_SRC, loader: 'ts' }));
      },
    }],
  });
  ({ mount } = await import(pathToFileURL(outfile).href));
});
after(() => { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); });
beforeEach(() => {
  server = fakeServer();
  globalThis.fetch = server.fetch;
  dom.window.fetch = server.fetch;
  Object.defineProperty(dom.window.document, 'hidden', { value: false, configurable: true });
});
afterEach(() => view?.unmount());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = fn(); if (v) return v; } catch { /* retry */ }
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}: ${view.el.textContent.slice(0, 600)}`);
    await sleep(5);
  }
}
const text = () => view.el.textContent;
const quote = (over = {}) => ({ referenceId: 'RA-300001', statusToken: 'qs1.token.sig', submittedAt: Date.now(), ...over });
const $$ = (sel) => [...view.el.querySelectorAll(sel)];

test('in progress: approved wording, reference and a live region; no prices', async () => {
  view = mount(quote());
  await waitFor(() => server.calls.length >= 1, 'first check');
  assert.match(text(), /Request received/);
  assert.match(text(), /We’re preparing your quote/);
  assert.match(text(), /Usually 2–3 minutes/);
  assert.match(text(), /0:0\d elapsed/);
  assert.match(text(), /Your prices will appear here automatically\. No need to refresh\./);
  assert.match(text(), /We’ll email your quote even if you close this window\./);
  assert.match(text(), /RA-300001/);
  // The reference sits directly under the vehicle/transport line, above the timer (visible without scrolling on phones).
  const order = [...view.el.querySelector('.rqx-main').children].map((e) => e.className.split(' ')[0]);
  assert.equal(order.indexOf('rqx-ref'), order.indexOf('rqx-meta') + 1);
  assert.ok(order.indexOf('rqx-ref') < order.indexOf('rqx-status'));
  assert.equal(view.el.querySelector('.rqx-ref').textContent, 'Reference RA-300001');
  assert.doesNotMatch(text(), /\$/);
  assert.deepEqual(server.calls[0], { statusToken: 'qs1.token.sig' });
  const dialog = view.el.querySelector('[role="dialog"]');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.ok(document.getElementById(dialog.getAttribute('aria-labelledby')));
  assert.ok(view.el.querySelector('[aria-live="polite"]'));
});

test('updates to approved without a refresh: both options, prices, payment split and booking links', async () => {
  server.responses.push({ status: 200, body: { state: 'in_progress' } }, { status: 200, body: APPROVED });
  view = mount(quote());
  await waitFor(() => /Your quote is ready!/.test(text()), 'approved');
  for (const s of ['2020 Toyota Camry', 'Atlanta,\u00a0GA', 'Tampa,\u00a0FL', 'Open carrier', 'RA-300001', '$412.31', '$61.24', '$351.07', '$598.00', 'Cash Discount', 'All-Inclusive', '$0.00',
    'Save $185.69 with Silver', 'Price locked when booking is confirmed', 'Authorized at booking', 'Pay carrier at delivery', 'Due at delivery']) {
    assert.ok(text().includes(s), s);
  }
  assert.match(text(), /Your card is authorized at booking\. We charge only after a carrier accepts your shipment and we confirm the assignment\./);
  const links = Object.fromEntries($$('a[href]').map((a) => [a.textContent.trim(), a.getAttribute('href')]));
  assert.equal(links['Book Silver'], APPROVED.options[0].bookingUrl);
  assert.equal(links['Book Gold'], APPROVED.options[1].bookingUrl);
  const callsAtApproval = server.calls.length;
  await sleep(150);
  assert.equal(server.calls.length, callsAtApproval, 'polling stops once prices are shown');
});

test('Gold-only quote: one option and the U.S. Virgin Islands note', async () => {
  server.responses.push({ status: 200, body: { ...APPROVED, goldOnly: true, options: [APPROVED.options[1]] } });
  view = mount(quote());
  await waitFor(() => /Book Gold/.test(text()), 'gold');
  assert.doesNotMatch(text(), /Book Silver/);
  assert.match(text(), /U\.S\. Virgin Islands are available with Gold All-Inclusive only/);
});

test('review, booked, expired and invalid each show their own message and stop polling', async () => {
  const cases = [
    [{ status: 200, body: { state: 'review' } }, /needs a quick review/],
    [{ status: 200, body: { state: 'booked', bookedPackage: 'gold', paymentAuthorized: false, bookingConfirmed: false, continueUrl: 'https://www.example.test/book/gold?token=t&src=web' } }, /Your booking is in progress/],
    [{ status: 200, body: { state: 'booked', bookedPackage: 'gold', paymentAuthorized: true, bookingConfirmed: true, viewUrl: 'https://www.example.test/book/gold?token=t&src=web' } }, /Your booking is confirmed/],
    [{ status: 401, body: { state: 'expired', reason: 'token_expired' } }, /This page has timed out/],
    [{ status: 200, body: { state: 'expired', reason: 'closed' } }, /This quote has expired/],
    [{ status: 200, body: { state: 'expired', reason: 'canceled' } }, /booking was canceled/],
    [{ status: 404, body: { state: 'invalid' } }, /couldn't find this quote/],
  ];
  for (const [response, pattern] of cases) {
    server = fakeServer();
    globalThis.fetch = server.fetch;
    server.responses.push(response);
    view = mount(quote());
    await waitFor(() => pattern.test(text()), String(pattern));
    await sleep(80);
    assert.equal(server.calls.length, 1, `${pattern}: no further checks`);
    view.unmount();
    view = null;
  }
});

test('booking in progress: "Continue Booking", with telephone help as the secondary option', async () => {
  server.responses.push({ status: 200, body: { state: 'booked', bookedPackage: 'silver', paymentAuthorized: false, bookingConfirmed: false, continueUrl: 'https://www.example.test/book/silver?token=t&src=web', viewUrl: null } });
  view = mount(quote());
  const a = await waitFor(() => $$('a').find((x) => x.textContent.trim() === 'Continue Booking'), 'continue');
  assert.equal(a.getAttribute('href'), 'https://www.example.test/book/silver?token=t&src=web');
  assert.match(text(), /You selected Silver Cash Discount\./);
  assert.equal($$('a').find((x) => x.textContent.trim() === 'Call (754) 600-5772').getAttribute('href'), 'tel:+17546005772');
});

test('booking confirmed: "View Booking" only when a booking page can show it', async () => {
  server.responses.push({ status: 200, body: { state: 'booked', bookedPackage: 'gold', paymentAuthorized: true, bookingConfirmed: true, continueUrl: null, viewUrl: 'https://www.example.test/book/gold?token=t&src=web' } });
  view = mount(quote());
  const a = await waitFor(() => $$('a').find((x) => x.textContent.trim() === 'View Booking'), 'view');
  assert.equal(a.getAttribute('href'), 'https://www.example.test/book/gold?token=t&src=web');
  assert.match(text(), /authorized, not charged/);
  view.unmount();
  server = fakeServer(); globalThis.fetch = server.fetch;
  server.responses.push({ status: 200, body: { state: 'booked', bookedPackage: 'gold', paymentAuthorized: true, bookingConfirmed: true, continueUrl: null, viewUrl: null } });
  view = mount(quote());
  await waitFor(() => /Your booking is confirmed/.test(text()), 'confirmed');
  assert.equal($$('a').some((x) => x.textContent.trim() === 'View Booking'), false);
});

test('expired quote vs canceled booking vs a timed-out page: different messages and buttons', async () => {
  const cases = [
    [{ status: 200, body: { state: 'expired', reason: 'closed' } }, 'Get a New Quote', '/quote'],
    [{ status: 200, body: { state: 'expired', reason: 'canceled' } }, 'Request a New Quote', '/quote'],
  ];
  for (const [response, label, href] of cases) {
    server = fakeServer(); globalThis.fetch = server.fetch;
    server.responses.push(response);
    view = mount(quote());
    const a = await waitFor(() => $$('a').find((x) => x.textContent.trim() === label), label);
    assert.equal(a.getAttribute('href'), href);
    assert.ok($$('a').some((x) => x.getAttribute('href') === 'tel:+17546005772'), 'telephone help offered');
    view.unmount(); view = null;
  }
  server = fakeServer(); globalThis.fetch = server.fetch;
  server.responses.push({ status: 401, body: { state: 'expired', reason: 'token_expired' } });
  view = mount(quote());
  await waitFor(() => /This page has timed out/.test(text()), 'timed out');
  assert.match(text(), /Your quote is not affected/);
  assert.equal($$('a').some((x) => /New Quote/.test(x.textContent)), false, 'a timed-out page never sends the customer for a new quote');
});

test('waiting screen: "Close and wait for my email"', async () => {
  view = mount(quote());
  await waitFor(() => server.calls.length >= 1, 'first check');
  assert.ok($$('button').some((b) => b.textContent.trim() === 'Close and wait for my email'));
});

test('Gold only: singular heading, no "choose", U.S. Virgin Islands route and pickup port', async () => {
  server.responses.push({ status: 200, body: { ...APPROVED, delivery: 'St. John, VI', goldOnly: true, options: [APPROVED.options[1]],
    usvi: { identified: true, island: 'St. John', arrivalPort: 'Crown Bay, St. Thomas', departurePort: 'Port Everglades, Florida', viaOtherIsland: true } } });
  view = mount(quote());
  await waitFor(() => /Your shipping quote is ready\./.test(text()), 'singular heading');
  assert.doesNotMatch(text(), /Choose the option/);
  assert.match(text(), /Inland transport from Atlanta, GA to Port Everglades, Florida/);
  assert.match(text(), /Ocean freight to Crown Bay, St\. Thomas/);
  assert.match(text(), /They are not delivered directly to St\. John\./);
  // One total price, no breakdown.
  assert.doesNotMatch(text(), /Payable to Road America|Carrier balance at delivery|Payable to the carrier/);
  assert.doesNotMatch(text(), /Authorized at booking|Due at delivery/);
  assert.match(text(), /\$598\.00Total transportation cost/);
  assert.match(text(), /Your card is authorized at booking\./);
  assert.equal($$('section[data-package]').length, 1);
});

test('Gold only, island not identified: the port is confirmed by our team, never guessed', async () => {
  server.responses.push({ status: 200, body: { ...APPROVED, delivery: 'Red Hook, VI', goldOnly: true, options: [APPROVED.options[1]], usvi: { identified: false, departurePort: 'Port Everglades, Florida' } } });
  view = mount(quote());
  await waitFor(() => /Your shipping quote is ready\./.test(text()), 'heading');
  assert.match(text(), /Our team will confirm your arrival port/);
  assert.doesNotMatch(text(), /Crown Bay|Container Port/);
});

test('package cards: Silver then Gold, aligned rows, booking links; savings only when Silver is lower', async () => {
  server.responses.push({ status: 200, body: APPROVED });
  view = mount(quote());
  await waitFor(() => /Book Gold/.test(text()), 'approved');
  const cards = $$('section[data-package]');
  assert.deepEqual(cards.map((c) => c.dataset.package), ['silver', 'gold']);
  for (const c of cards) {
    assert.deepEqual([...c.querySelectorAll('.rqx-card__name, .rqx-card__price, .rqx-card__label, .rqx-card__note, .rqx-card__rows, .rqx-card__btnwrap')].map((e) => e.className.split(' ')[0]),
      ['rqx-card__name', 'rqx-card__price', 'rqx-card__label', 'rqx-card__note', 'rqx-card__rows', 'rqx-card__btnwrap'], 'same structure in both cards');
  }
  assert.equal($$('button').some((b) => b.textContent.includes('See details')), false);
  for (const [silverTotal, goldTotal] of [[598, 598], [700, 598]]) {
    view.unmount();
    server = fakeServer(); globalThis.fetch = server.fetch;
    server.responses.push({ status: 200, body: { ...APPROVED, options: [{ ...APPROVED.options[0], total: silverTotal }, { ...APPROVED.options[1], total: goldTotal }] } });
    view = mount(quote());
    await waitFor(() => /Book Gold/.test(text()), 'approved');
    assert.doesNotMatch(text(), /Save .* with Silver/, `no savings line for Silver ${silverTotal} vs Gold ${goldTotal}`);
  }
});

test('full-screen: rendered above the page, page hidden from assistive tech and scroll-locked, restored on close', async () => {
  const sibling = document.createElement('div');
  sibling.id = 'site-header';
  document.body.appendChild(sibling);
  let closed = 0;
  view = mount(quote(), () => { closed += 1; });
  await waitFor(() => server.calls.length >= 1, 'first check');
  const dialog = document.querySelector('.rqx[role="dialog"]');
  assert.equal(dialog.parentElement, document.body, 'portal on <body>, outside the page');
  assert.equal(view.host.contains(dialog), false);
  assert.equal(sibling.getAttribute('aria-hidden'), 'true');
  assert.equal(sibling.inert, true);
  assert.equal(document.documentElement.style.overflow, 'hidden');
  assert.equal(document.body.style.overflow, 'hidden');
  assert.equal(document.activeElement?.id, dialog.getAttribute('aria-labelledby'), 'focus on the heading');
  view.unmount(); view = null;
  assert.equal(sibling.getAttribute('aria-hidden'), null);
  assert.equal(Boolean(sibling.inert), false);
  assert.equal(document.documentElement.style.overflow, '');
  assert.equal(document.body.style.overflow, '');
  sibling.remove();
  assert.equal(closed, 0);
});

test('waiting reassurance changes over time; the elapsed timer is real time and never announced', async () => {
  view = mount(quote({ submittedAt: Date.now() - 50_000 }));
  await waitFor(() => server.calls.length >= 1, 'first check');
  assert.match(text(), /We’re still preparing your quote\. There’s nothing else you need to do\./);
  assert.match(text(), /0:5\d elapsed/);
  const timer = document.querySelector('.rqx-status__time');
  assert.equal(timer.getAttribute('aria-hidden'), 'true');
  assert.equal(timer.closest('[aria-live]'), null);
  view.unmount();
  server = fakeServer(); globalThis.fetch = server.fetch;
  view = mount(quote({ submittedAt: Date.now() - 100_000 }));
  await waitFor(() => server.calls.length >= 1, 'first check');
  assert.match(text(), /Thank you for your patience\. Your prices will appear automatically when ready\./);
  assert.match(text(), /Usually 2–3 minutes/);
});

test('three consecutive failures show the temporary error; "Try again" checks once more', async () => {
  server.responses.push('network', { status: 503, body: { state: 'error' } }, { status: 500, body: {} });
  view = mount(quote());
  await waitFor(() => /couldn't load your prices right now/.test(text()), 'error');
  assert.equal(server.calls.length, 3);
  await sleep(80);
  assert.equal(server.calls.length, 3, 'no automatic checks after the error');
  server.responses.push({ status: 200, body: APPROVED });
  $$('button').find((b) => b.textContent.trim() === 'Try again').click();
  await waitFor(() => /Your quote is ready!/.test(text()), 'approved after retry');
});

test('one failure does not show an error', async () => {
  server.responses.push('network', { status: 200, body: APPROVED });
  view = mount(quote());
  await waitFor(() => /Your quote is ready!/.test(text()), 'approved');
});

test('timeout after the waiting period; "Check again" makes a single check', async () => {
  view = mount(quote());
  await waitFor(() => /taking a little longer than usual/.test(text()), 'timeout', 3000);
  const n = server.calls.length;
  assert.ok(n > 3 && n < 40, `scheduled checks: ${n}`);
  await sleep(100);
  assert.equal(server.calls.length, n, 'no checks after the timeout');
  $$('button').find((b) => b.textContent.trim() === 'Check again').click();
  await waitFor(() => server.calls.length === n + 1, 'one manual check');
  await sleep(100);
  assert.equal(server.calls.length, n + 1);
  assert.match(text(), /taking a little longer than usual/);
});

test('no checks while the tab is hidden; one as soon as it is visible again', async () => {
  view = mount(quote());
  await waitFor(() => server.calls.length >= 1, 'first check');
  Object.defineProperty(dom.window.document, 'hidden', { value: true, configurable: true });
  await sleep(60);
  const hiddenCalls = server.calls.length;
  await sleep(120);
  assert.equal(server.calls.length, hiddenCalls, 'nothing while hidden');
  server.responses.push({ status: 200, body: APPROVED });
  Object.defineProperty(dom.window.document, 'hidden', { value: false, configurable: true });
  dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
  await waitFor(() => /Your quote is ready!/.test(text()), 'approved after return');
});

test('closing stops all checks, at any time (button, Escape)', async () => {
  let closed = 0;
  view = mount(quote(), () => { closed += 1; view.unmount(); });
  await waitFor(() => server.calls.length >= 1, 'first check');
  dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(closed, 1);
  const n = server.calls.length;
  await sleep(150);
  assert.equal(server.calls.length, n, 'no checks after closing');
  view = null;
});

test('without a status token the screen falls back to "we\'ll email your quote" and makes no calls', async () => {
  view = mount(quote({ statusToken: null }));
  await sleep(60);
  assert.equal(server.calls.length, 0);
  assert.match(text(), /We'll email your quote as soon as it's ready\./);
  assert.match(text(), /RA-300001/);
});

test('journey events: shown, prices viewed (once, after 1 s on screen), book click with package, closed', async () => {
  server.responses.push({ status: 200, body: APPROVED });
  let closed = 0;
  view = mount(quote(), () => { closed += 1; });
  await waitFor(() => /Book Gold/.test(text()), 'approved');
  assert.deepEqual(server.beacons.map((b) => b.event), ['confirmation_shown']);
  await waitFor(() => server.beacons.some((b) => b.event === 'prices_viewed'), 'prices viewed', 3000);
  const viewed = server.beacons.find((b) => b.event === 'prices_viewed');
  assert.equal(viewed.detail.options, 2);
  assert.equal(viewed.token, 'qs1.token.sig');
  const gold = $$('a').find((a) => a.textContent.trim() === 'Book Gold');
  gold.addEventListener('click', (e) => e.preventDefault()); // stay on the page in the test
  gold.click();
  const click = server.beacons.at(-1);
  assert.equal(click.event, 'book_clicked');
  assert.deepEqual(click.detail, { package: 'gold' });
  $$('button').find((b) => b.textContent.trim() === 'Decide later').click();
  assert.equal(closed, 1);
  const closeEvent = server.beacons.at(-1);
  assert.equal(closeEvent.event, 'screen_closed');
  assert.equal(closeEvent.detail.state, 'approved');
  assert.equal(server.beacons.filter((b) => b.event === 'prices_viewed').length, 1);
  assert.equal(JSON.stringify(server.beacons).includes('RA-300001'), false, 'beacons carry no reference or personal data');
});

test('journey events: leaving and returning while waiting, with the waiting interval; never labelled abandonment', async () => {
  view = mount(quote({ submittedAt: Date.now() - 75_000 }));
  await waitFor(() => server.calls.length >= 1, 'first check');
  Object.defineProperty(dom.window.document, 'hidden', { value: true, configurable: true });
  dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
  Object.defineProperty(dom.window.document, 'hidden', { value: false, configurable: true });
  dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
  const left = server.beacons.find((b) => b.event === 'page_left');
  assert.equal(left.detail.state, 'in_progress');
  assert.equal(left.detail.wait_bucket, '1-2m');
  assert.ok(server.beacons.some((b) => b.event === 'page_returned'));
  assert.equal(server.beacons.some((b) => /abandon/.test(b.event)), false);
});

test('React StrictMode (development double mount) with real abort behaviour: polling still runs to the result', async () => {
  // Like a browser: an aborted request rejects with AbortError instead of answering.
  const inner = server.fetch;
  const abortable = async (url, opts) => {
    await sleep(10);
    if (opts?.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    return inner(url, opts);
  };
  globalThis.fetch = abortable;
  dom.window.fetch = abortable;
  server.responses.push({ status: 200, body: { state: 'in_progress' } }, { status: 200, body: APPROVED });
  view = mount(quote(), () => {}, { strict: true });
  await waitFor(() => /Your quote is ready!/.test(text()), 'approved under StrictMode');
});

test('prices viewed on a small screen: one card half visible counts; none visible does not', async () => {
  // Controllable IntersectionObserver: the test decides which cards are on screen.
  const observers = [];
  globalThis.IntersectionObserver = class {
    constructor(cb) { this.cb = cb; this.targets = []; observers.push(this); }
    observe(t) { this.targets.push(t); }
    disconnect() { this.targets = []; }
    fire(target, ratio) { this.cb([{ target, isIntersecting: ratio > 0, intersectionRatio: ratio }]); }
  };
  try {
    server.responses.push({ status: 200, body: APPROVED });
    view = mount(quote());
    await waitFor(() => observers.length === 1 && observers[0].targets.length === 2, 'both cards observed');
    const [silverCard, goldCard] = observers[0].targets;
    await sleep(1300);
    assert.equal(server.beacons.some((b) => b.event === 'prices_viewed'), false, 'nothing visible yet');
    observers[0].fire(goldCard, 0.2); // a sliver of Gold
    observers[0].fire(silverCard, 0.6); // Silver mostly on screen, Gold below the fold
    await waitFor(() => server.beacons.some((b) => b.event === 'prices_viewed'), 'prices viewed', 3000);
    // Scrolling a card away before 1 s cancels; the earlier view still stands once.
    observers[0].fire(silverCard, 0);
    assert.equal(server.beacons.filter((b) => b.event === 'prices_viewed').length, 1);
    const cardViews = server.beacons.filter((b) => b.event === 'package_card_viewed');
    assert.deepEqual(cardViews.map((b) => b.detail.package), ['silver'], 'only Silver was really seen');
    assert.equal(server.beacons.some((b) => b.event === 'price_summary_viewed'), false);
  } finally {
    delete globalThis.IntersectionObserver;
  }
});

test('package exposure: each card recorded separately, once each; no compact summary in this design', async () => {
  const observers = [];
  globalThis.IntersectionObserver = class {
    constructor(cb) { this.cb = cb; this.targets = []; observers.push(this); }
    observe(t) { this.targets.push(t); }
    disconnect() { this.targets = []; }
    fire(target, ratio) { this.cb([{ target, isIntersecting: ratio > 0, intersectionRatio: ratio }]); }
  };
  try {
    server.responses.push({ status: 200, body: APPROVED });
    view = mount(quote());
    await waitFor(() => observers.length === 1 && observers[0].targets.length === 2, 'targets observed');
    const [silverCard, goldCard] = observers[0].targets;
    observers[0].fire(goldCard, 0.8);
    await waitFor(() => server.beacons.some((b) => b.event === 'package_card_viewed' && b.detail.package === 'gold'), 'gold viewed', 3000);
    observers[0].fire(goldCard, 0);
    observers[0].fire(goldCard, 0.9); // seen again: not recorded twice
    observers[0].fire(silverCard, 0.9);
    await waitFor(() => server.beacons.some((b) => b.event === 'package_card_viewed' && b.detail.package === 'silver'), 'silver viewed', 3000);
    await sleep(1200);
    const count = (e, pkg) => server.beacons.filter((b) => b.event === e && (!pkg || b.detail.package === pkg)).length;
    assert.equal(count('price_summary_viewed'), 0);
    assert.equal(count('package_card_viewed', 'gold'), 1);
    assert.equal(count('package_card_viewed', 'silver'), 1);
    assert.equal(count('prices_viewed'), 1);
  } finally {
    delete globalThis.IntersectionObserver;
  }
});

test('prices viewed is not recorded when the only visible card scrolls away within 1 s', async () => {
  const observers = [];
  globalThis.IntersectionObserver = class {
    constructor(cb) { this.cb = cb; this.targets = []; observers.push(this); }
    observe(t) { this.targets.push(t); }
    disconnect() { this.targets = []; }
    fire(target, ratio) { this.cb([{ target, isIntersecting: ratio > 0, intersectionRatio: ratio }]); }
  };
  try {
    server.responses.push({ status: 200, body: APPROVED });
    view = mount(quote());
    await waitFor(() => observers.length === 1 && observers[0].targets.length === 2, 'both cards observed');
    const [silverCard] = observers[0].targets;
    observers[0].fire(silverCard, 0.7);
    await sleep(300);
    observers[0].fire(silverCard, 0.1);
    await sleep(1300);
    assert.equal(server.beacons.some((b) => b.event === 'prices_viewed'), false);
  } finally {
    delete globalThis.IntersectionObserver;
  }
});
