// Admin → Customer Journey & Conversion in a simulated browser (React 19 +
// jsdom). The metrics service is stubbed with a fixed report; nothing external
// is contacted. Run: npm run test:confirmation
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
let mount, tmpDir, dom, view;

const timing = (m) => ({ count: 3, medianSeconds: m, averageSeconds: m + 20, p90Seconds: m + 80 });
const group = (key, requests, completed) => ({ key, requests, approved: requests, completed, conversionRate: Math.round((completed / requests) * 1000) / 10 });
const REPORT = {
  range: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-31T00:00:00.000Z', observationDays: 7, generatedAt: '2026-12-30T00:00:00.000Z' },
  truncated: false,
  totals: { quoteRequests: 40, pricingApproved: 30, manualReview: 8, confirmationShown: 38, pricesViewed: 18, approvedNotViewedOnWebsite: 12, packageSelected: 10, bookingCompleted: 7, bookingCanceled: 1 },
  rates: { approvalRate: 75, viewRateOfApproved: 60, bookingConversionRate: 17.5, bookingConversionOfApproved: 23.3, authorizationRate: 87.5, captureRate: 42.9 },
  funnel: [
    { event: 'quote_submitted', label: 'Quote requests', count: 40, ofRequests: 100, ofPrevious: null, dropOff: null },
    { event: 'pricing_approved', label: 'Pricing approved', count: 30, ofRequests: 75, ofPrevious: 75, dropOff: 10 },
    { event: 'payment_authorized', label: 'Payment authorized (booking completed)', count: 7, ofRequests: 17.5, ofPrevious: 70, dropOff: 3 },
  ],
  channels: {
    rows: [
      { key: 'website', label: 'Website (booked from the confirmation screen)', bookingOpened: 9, packageSelected: 6, bookingCompleted: 4, conversionOfOpened: 44.4 },
      { key: 'email_only', label: 'Email only (no website price view)', bookingOpened: 4, packageSelected: 2, bookingCompleted: 1, conversionOfOpened: 25 },
      { key: 'email_after_website_view', label: 'Email, after viewing prices on the website', bookingOpened: 2, packageSelected: 1, bookingCompleted: 1, conversionOfOpened: 50 },
      { key: 'unknown', label: 'Unknown source', bookingOpened: 2, packageSelected: 1, bookingCompleted: 1, conversionOfOpened: 50 },
    ],
    combined: { bookingOpened: 17, packageSelected: 10, bookingCompleted: 7, conversionOfOpened: 41.2 },
    websiteExposure: { approved: 30, viewedOnWebsite: 18, viewRate: 60, bookedAfterWebsiteView: 5, bookedViaWebsite: 4, bookedViaEmailAfterWebsiteView: 1, viewToBookRate: 27.8 },
  },
  packages: {
    silver: { eligibleQuotes: 28, cardViewed: 14, cardViewRate: 50, summaryViewed: 5, anyPriceExposure: 17, exposureRate: 50, selected: 4, selectionRate: 20, completed: 3, completionRate: 15, viewToBookRate: 14.3 },
    gold: { eligibleQuotes: 30, cardViewed: 12, cardViewRate: 40, summaryViewed: 5, anyPriceExposure: 15, exposureRate: 50, selected: 6, selectionRate: 20, completed: 4, completionRate: 15, viewToBookRate: 25 },
    summary: { bothEligible: 28, bothCardsViewed: 9, bothPricesSeen: 13, bothPricesSeenRate: 46.4, goldOnlyQuotes: 2, silverShareOfSelections: 40, goldShareOfSelections: 60 },
  },
  outcomes: [
    { key: 'booked', label: 'Booked (payment authorized)', count: 6, ofRequests: 15 },
    { key: 'pending', label: 'Pending: still within the observation period', count: 9, ofRequests: 22.5 },
    { key: 'abandoned', label: 'Confirmed abandonment: opened booking, did not book', count: 3, ofRequests: 7.5 },
    { key: 'no_booking_activity', label: 'Approved, never opened a booking page', count: 13, ofRequests: 32.5 },
    { key: 'manual_review', label: 'Manual review (no automatic approval)', count: 8, ofRequests: 20 },
    { key: 'awaiting_pricing', label: 'Awaiting pricing', count: 0, ofRequests: 0 },
    { key: 'canceled', label: 'Booked, then canceled', count: 1, ofRequests: 2.5 },
  ],
  payments: { checkoutStarted: 8, authorized: 7, captured: 3, source: 'payment_records', outstandingHolds: 3, outstandingAuthorizedCents: 412345, paymentsCaptured: 3, grossPaymentsCollectedCents: 350000 },
  timing: { submissionToApproval: timing(166), approvalToPricesViewed: timing(12), pricesViewedToPackageSelected: timing(240), pricesViewedToBookingCompleted: timing(900) },
  departures: { departedWhileWaiting: 5, byWaitInterval: [{ interval: '0-30s', left: 1, returnedToScreen: 0, laterOpenedBooking: 0, booked: 1 }, { interval: '1-2m', left: 4, returnedToScreen: 2, laterOpenedBooking: 3, booked: 1 }], returning: { departedThenReturnedToScreen: 2, departedThenBookedFromEmail: 1 } },
  abandonment: { observationDays: 7, eligible: 10, abandoned: 3, stillObserving: 4, abandonmentRate: 30 },
  devices: [group('mobile', 25, 4), group('desktop', 15, 3)],
  sources: [{ ...group('google / cpc', 20, 5), source: 'google', medium: 'cpc' }, { ...group('direct / (none)', 20, 2), source: 'direct', medium: '(none)' }],
  campaigns: [group('winter', 12, 4)],
  landingPages: [group('/quote', 30, 6)],
  failures: {
    statusErrors: { events: 2, journeys: 1, rateOfRequests: 2.5 }, screenErrorsShown: { events: 1, journeys: 1, rateOfScreens: 2.6 },
    timeoutsShown: { journeys: 2, rateOfScreens: 5.3 }, bookingApiErrors: { events: 0, journeys: 0 },
    checkoutPaymentFailures: { events: 2, journeys: 1, rateOfCheckouts: 12.5 }, captureFailures: { events: 0, journeys: 0 },
  },
};

before(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://app.test/admin/journey', pretendToBeVisual: true });
  for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event']) {
    Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'journey-page-test-'));
  const entry = path.join(tmpDir, 'entry.jsx');
  fs.writeFileSync(entry, `import { createRoot } from 'react-dom/client';
import AdminJourneyPage from ${JSON.stringify(path.join(root, 'src/pages/AdminJourneyPage.tsx').replace(/\\/g, '/'))};
export function mount() { const el = document.createElement('div'); document.body.appendChild(el); const r = createRoot(el); r.render(<AdminJourneyPage />); return { el, unmount: () => { r.unmount(); el.remove(); } }; }`);
  const outfile = path.join(tmpDir, 'bundle.mjs');
  await esbuild.build({
    entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser', outfile, jsx: 'automatic',
    nodePaths: [path.join(root, 'node_modules')], define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'warning',
    plugins: [{
      name: 'journey-page-stubs',
      setup(b) {
        b.onResolve({ filter: /services\/adminJourneyMetricsService$/ }, () => ({ path: 'metrics', namespace: 'stub' }));
        b.onLoad({ filter: /^metrics$/, namespace: 'stub' }, () => ({ contents: 'export const getJourneyMetrics = (p) => globalThis.__METRICS__(p);', loader: 'js' }));
      },
    }],
  });
  ({ mount } = await import(pathToFileURL(outfile).href));
});
after(() => { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); });
let calls;
beforeEach(() => { calls = []; globalThis.__METRICS__ = async (p) => { calls.push(p); return REPORT; }; });
afterEach(() => view?.unmount());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label) {
  const end = Date.now() + 3000;
  for (;;) {
    if (fn()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}: ${view.el.textContent.slice(0, 400)}`);
    await sleep(5);
  }
}
const text = () => view.el.textContent;

test('loads the last 30 days and shows every required section', async () => {
  view = mount();
  await waitFor(() => /Booking funnel and drop-off/.test(text()), 'report');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].observationDays, 7);
  for (const s of [
    'Quote requests', 'Pricing approved', 'Prices viewed on website', 'Bookings confirmed', 'Payment authorization rate', 'Capture rate',
    'Outstanding card holds', 'Gross payments collected', 'Booking funnel and drop-off', 'Quote outcomes', 'Website, email and combined booking conversion', 'Silver and Gold', 'Timing',
    'Departure while waiting for prices', 'Booking abandonment', 'Mobile and desktop conversion', 'Traffic source conversion',
    'Campaigns', 'Original landing page', 'Technical failures', 'How each metric is calculated',
  ]) assert.ok(text().includes(s), s);
});

test('figures: rates, revenue kept separate from authorizations, durations, channels', async () => {
  view = mount();
  await waitFor(() => /Gross payments collected/.test(text()), 'report');
  for (const s of ['17.5% of requests', '$4,123', '$3,500', '2 min 46 s', '87.5%', '42.9%', 'not earnings or profit', 'never assumed to be email', 'Combined (no double counting)', 'Pending: still within the observation period', 'Confirmed abandonment', 'Gold-only quotes excluded from Silver', 'paid is never inferred']) {
    assert.ok(text().includes(s), s);
  }
  assert.equal(text().includes('Collected revenue'), false, 'renamed to Gross payments collected');
  const channelTable = [...view.el.querySelectorAll('table')].find((t) => /Booking conversion by channel/.test(t.textContent));
  assert.match(channelTable.textContent, /Combined \(no double counting\)1710741\.2%/);
  const pkgTable = [...view.el.querySelectorAll('table')].find((t) => /Package exposure/.test(t.textContent));
  assert.match(pkgTable.textContent, /Silver \(Cash Discount\)2814 · 50%/);
  const srcTable = [...view.el.querySelectorAll('table')].find((t) => /traffic source and medium/.test(t.textContent));
  assert.match(srcTable.textContent, /googlecpc/);
});

test('date filter: Apply requests the chosen range and observation period', async () => {
  view = mount();
  await waitFor(() => calls.length === 1, 'first load');
  const [fromInput, toInput] = view.el.querySelectorAll('input[type="date"]');
  const set = (el, v) => { Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new dom.window.Event('input', { bubbles: true })); };
  set(fromInput, '2026-11-01');
  set(toInput, '2026-11-30');
  const select = view.el.querySelector('select');
  Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set.call(select, '14');
  select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await sleep(10);
  view.el.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await waitFor(() => calls.length === 2, 'second load');
  assert.deepEqual(calls[1], { from: '2026-11-01', to: '2026-11-30', observationDays: 14 });
});

test('shows the server\'s message when analytics are not set up', async () => {
  globalThis.__METRICS__ = async () => { throw new Error('Journey analytics are not set up yet (the journey_events table has not been created).'); };
  view = mount();
  await waitFor(() => /not set up yet/.test(text()), 'error');
  assert.ok(view.el.querySelector('[role="alert"]'));
});
