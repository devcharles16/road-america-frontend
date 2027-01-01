import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attributionOf, computeJourneyMetrics, normalizeSourceName, parseMetricsQuery } from '../journeyMetrics.js';

const T0 = Date.parse('2026-12-01T12:00:00Z');
const DAY = 86_400;
const at = (s) => new Date(T0 + s * 1000).toISOString();
const e = (journey_id, event, s, extra = {}) => ({ journey_id, event, occurred_at: at(s), channel: null, package: null, device: null, detail: {}, ...extra });
const submit = (j, s, device, detail = {}) => e(j, 'quote_submitted', s, { device, detail });
const approve = (j, s, goldOnly = false) => e(j, 'pricing_approved', s, { detail: { gold_only: goldOnly } });
const card = (j, s, pkg) => e(j, 'package_card_viewed', s, { package: pkg });
const book = (j, s, pkg, channel) => [
  e(j, 'package_selected', s, { channel, package: pkg }),
  e(j, 'booking_details_submitted', s + 100),
  e(j, 'checkout_started', s + 200, { package: pkg, detail: { amount_cents: pkg === 'gold' ? 110000 : 6000 } }),
  e(j, 'payment_authorized', s + 260, { package: pkg, detail: { amount_cents: pkg === 'gold' ? 110000 : 6000 } }),
  e(j, 'booking_completed', s + 260, { package: pkg }),
];

const rows = [
  // WEB: website-only. Saw summary and both cards on the screen; booked Gold from the screen; captured.
  submit('web', 0, 'mobile', { utm_source: 'Google', utm_medium: 'cpc', click_id: 'google', landing_path: '/quote' }),
  e('web', 'confirmation_shown', 1), approve('web', 150),
  e('web', 'price_summary_viewed', 152), e('web', 'prices_viewed', 152),
  card('web', 155, 'silver'), card('web', 158, 'gold'),
  e('web', 'booking_opened', 200, { channel: 'web', package: 'gold' }),
  ...book('web', 230, 'gold', 'web'),
  e('web', 'payment_captured', 3 * DAY, { detail: { amount_cents: 110000 } }),
  // EMAIL: email-only. Closed the screen while waiting; booked Silver from the email link the next day.
  submit('email', 10, 'desktop', { referrer_host: 'www.google.com' }),
  e('email', 'confirmation_shown', 11),
  e('email', 'screen_closed', 40, { detail: { state: 'in_progress', wait_bucket: '0-30s' } }),
  approve('email', 300),
  e('email', 'booking_opened', DAY, { channel: 'email', package: 'silver' }),
  ...book('email', DAY + 60, 'silver', 'unknown'), // selection source lost: the email opening decides
  // MIXED: viewed the Silver card on the website, left, then booked Silver from the email link.
  submit('mixed', 20, 'mobile', { referrer_host: 'l.facebook.com' }),
  e('mixed', 'confirmation_shown', 21), approve('mixed', 200),
  card('mixed', 205, 'silver'), e('mixed', 'prices_viewed', 205),
  e('mixed', 'page_left', 260, { detail: { state: 'approved' } }),
  e('mixed', 'booking_opened', 2 * DAY, { channel: 'email', package: 'silver' }),
  ...book('mixed', 2 * DAY + 30, 'silver', 'email'),
  // REVIEW: manual review, never approved.
  submit('review', 30, 'desktop'), e('review', 'confirmation_shown', 31), e('review', 'pricing_review', 400, { detail: { kind: 'review' } }),
  // RETURNING: left at 45 s while waiting, came back, saw the Gold card, opened the website link, never paid (abandoned).
  submit('returning', 40, 'mobile', { utm_source: 'facebook', utm_medium: 'paid_social', utm_campaign: 'holiday' }),
  e('returning', 'confirmation_shown', 41),
  e('returning', 'page_left', 85, { detail: { state: 'in_progress', wait_bucket: '30-60s' } }),
  e('returning', 'page_returned', 150, { detail: { state: 'in_progress' } }),
  approve('returning', 180), card('returning', 185, 'gold'), e('returning', 'prices_viewed', 185),
  e('returning', 'booking_opened', 240, { channel: 'web', package: 'gold' }),
  // PENDING: approved 2 days before "now", nothing opened yet: still within the observation period.
  submit('pending', 50, 'tablet'), approve('pending', 28 * DAY),
  // GOLDONLY: USVI, Gold only; booked Gold via a link without a source.
  submit('goldonly', 60, 'desktop'), approve('goldonly', 400, true), card('goldonly', 410, 'gold'), e('goldonly', 'prices_viewed', 410),
  ...book('goldonly', 600, 'gold', 'unknown'),
  // SKIPPED: booking started before analytics recorded the opening (no booking_opened row): progression still counts it.
  submit('skipped', 70, 'desktop'), approve('skipped', 300), e('skipped', 'checkout_started', 5000, { package: 'gold' }),
  // OUT OF RANGE
  submit('old', -10 * DAY), approve('old', -10 * DAY + 100),
];

const payments = [
  { journey_id: 'web', status: 'captured', amount_cents: 110000, captured_amount_cents: 110000 },
  { journey_id: 'email', status: 'authorized', amount_cents: 6000, captured_amount_cents: null },
  { journey_id: 'mixed', status: 'expired', amount_cents: 6000, captured_amount_cents: null },
  { journey_id: 'goldonly', status: 'authorized', amount_cents: 110000, captured_amount_cents: null },
  { journey_id: 'old', status: 'authorized', amount_cents: 999999 }, // not in the cohort
];

const opts = { from: new Date(T0 - 3600_000), to: new Date(T0 + 3600_000), now: new Date(T0 + 30 * DAY * 1000), observationDays: 7, payments };
const m = computeJourneyMetrics(rows, opts);
const funnel = Object.fromEntries(m.funnel.map((s) => [s.event, s]));
const channel = Object.fromEntries(m.channels.rows.map((r) => [r.key, r]));
const outcome = Object.fromEntries(m.outcomes.map((r) => [r.key, r.count]));

test('cohort and totals', () => {
  assert.equal(m.totals.quoteRequests, 8);
  assert.equal(m.totals.pricingApproved, 7);
  assert.equal(m.totals.manualReview, 1);
  assert.equal(m.totals.bookingCompleted, 4);
});

test('funnel is quote-level progression: website price views are not a stage; skipped steps still count', () => {
  assert.deepEqual(m.funnel.map((s) => s.event), ['quote_submitted', 'pricing_approved', 'booking_opened', 'package_selected', 'booking_pickup_started', 'booking_delivery_started', 'booking_details_submitted', 'checkout_started', 'payment_authorized', 'payment_captured']);
  // web, email, mixed, returning opened; goldonly selected without an opening row; skipped reached checkout.
  assert.equal(funnel.booking_opened.count, 6);
  assert.equal(funnel.package_selected.count, 5);
  assert.equal(funnel.checkout_started.count, 5);
  assert.equal(funnel.payment_authorized.count, 4);
  assert.equal(funnel.payment_captured.count, 1);
  for (const s of m.funnel.slice(1)) assert.ok(s.dropOff >= 0, `${s.event} drop-off ${s.dropOff}`);
  assert.equal(funnel.booking_opened.dropOff, 1);
});

test('channels: each quote counted once; email split by whether prices were first seen on the website', () => {
  assert.deepEqual([channel.website.bookingOpened, channel.website.bookingCompleted], [2, 1]); // web, returning
  assert.deepEqual([channel.email_only.bookingOpened, channel.email_only.bookingCompleted], [1, 1]); // email
  assert.deepEqual([channel.email_after_website_view.bookingOpened, channel.email_after_website_view.bookingCompleted], [1, 1]); // mixed
  assert.deepEqual([channel.unknown.bookingOpened, channel.unknown.bookingCompleted], [2, 1]); // goldonly, skipped
  const sum = m.channels.rows.reduce((s, r) => s + r.bookingOpened, 0);
  assert.equal(m.channels.combined.bookingOpened, sum, 'combined = sum of buckets: no double counting');
  assert.equal(m.channels.combined.bookingCompleted, 4);
  assert.deepEqual(
    [m.channels.websiteExposure.viewedOnWebsite, m.channels.websiteExposure.bookedViaWebsite, m.channels.websiteExposure.bookedViaEmailAfterWebsiteView],
    [4, 1, 1],
  );
});

test('packages: eligible-only denominators; card and summary exposure kept apart', () => {
  const { silver, gold, summary } = m.packages;
  assert.equal(silver.eligibleQuotes, 6, 'the Gold-only quote is not eligible for Silver');
  assert.equal(gold.eligibleQuotes, 7);
  assert.equal(silver.cardViewed, 2); // web, mixed
  assert.equal(gold.cardViewed, 3); // web, returning, goldonly
  assert.equal(silver.summaryViewed, 1);
  assert.equal(silver.anyPriceExposure, 2);
  assert.equal(silver.selected, 2);
  assert.equal(gold.selected, 2);
  assert.equal(silver.completed, 2);
  assert.equal(gold.completed, 2);
  assert.equal(silver.viewToBookRate, 50); // mixed booked Silver after viewing; web viewed Silver but booked Gold
  assert.equal(gold.viewToBookRate, 66.7); // web and goldonly booked Gold after viewing; returning did not
  assert.equal(summary.bothEligible, 6);
  assert.equal(summary.bothCardsViewed, 1);
  assert.equal(summary.bothPricesSeen, 1);
  assert.equal(summary.goldOnlyQuotes, 1);
});

test('outcomes are exclusive: booked, pending, confirmed abandonment, manual review', () => {
  assert.equal(outcome.booked, 4);
  assert.equal(outcome.abandoned, 2); // returning, skipped
  assert.equal(outcome.pending, 1);
  assert.equal(outcome.manual_review, 1);
  assert.equal(Object.values(outcome).reduce((s, n) => s + n, 0), m.totals.quoteRequests);
  assert.equal(m.abandonment.abandoned, 2);
  assert.equal(m.abandonment.stillObserving, 1);
});

test('money from payment records: outstanding holds exclude captured, expired and other cohorts', () => {
  assert.equal(m.payments.source, 'payment_records');
  assert.equal(m.payments.outstandingHolds, 2);
  assert.equal(m.payments.outstandingAuthorizedCents, 116000);
  assert.equal(m.payments.grossPaymentsCollectedCents, 110000);
  const none = computeJourneyMetrics(rows, { ...opts, payments: null });
  assert.equal(none.payments.source, 'unavailable');
  assert.equal(none.payments.grossPaymentsCollectedCents, null);
});

test('returning and departures', () => {
  assert.equal(m.departures.departedWhileWaiting, 2);
  assert.equal(m.departures.returning.departedThenReturnedToScreen, 1);
  assert.equal(m.departures.returning.departedThenBookedFromEmail, 1);
  const b = Object.fromEntries(m.departures.byWaitInterval.map((r) => [r.interval, r]));
  assert.deepEqual([b['0-30s'].left, b['0-30s'].laterOpenedBooking, b['0-30s'].booked], [1, 1, 1]);
  assert.deepEqual([b['30-60s'].left, b['30-60s'].returnedToScreen, b['30-60s'].booked], [1, 1, 0]);
});

test('attribution: equivalent sources normalized, medium kept separate, paid never inferred', () => {
  assert.equal(normalizeSourceName('www.google.com'), 'google');
  assert.equal(normalizeSourceName('google.co.uk'), 'google');
  assert.equal(normalizeSourceName('l.facebook.com'), 'facebook');
  assert.equal(normalizeSourceName('FB'), 'facebook');
  assert.deepEqual(attributionOf({ utm_source: 'Google', utm_medium: 'CPC' }), { source: 'google', medium: 'cpc' });
  assert.deepEqual(attributionOf({ referrer_host: 'www.google.com' }), { source: 'google', medium: 'referral' });
  assert.deepEqual(attributionOf({ click_id: 'google' }), { source: 'google', medium: 'ad click (click id)' });
  assert.deepEqual(attributionOf({}), { source: 'direct', medium: '(none)' });
  const s = Object.fromEntries(m.sources.map((r) => [r.key, r]));
  assert.equal(s['google / cpc'].requests, 1);
  assert.equal(s['google / referral'].requests, 1);
  assert.equal(s['facebook / referral'].requests, 1);
  assert.equal(s['facebook / paid_social'].requests, 1);
  assert.equal(s['direct / (none)'].requests, 4);
  assert.equal(s['google / cpc'].source, 'google');
  assert.equal(s['google / cpc'].medium, 'cpc');
});

test('timing uses the first price seen (summary or card)', () => {
  assert.equal(m.timing.submissionToApproval.count, 7);
  assert.equal(m.timing.approvalToPricesViewed.medianSeconds, 5);
});

test('aggregate only: no journey ids in the output', () => {
  const text = JSON.stringify(m);
  for (const id of ['web', 'mixed', 'returning', 'goldonly', 'skipped']) assert.equal(text.includes(`"journey_id":"${id}"`) || text.includes(`:"${id}"`), false, id);
});

test('empty data gives zeros and nulls, not errors', () => {
  const z = computeJourneyMetrics([], { ...opts, payments: [] });
  assert.equal(z.totals.quoteRequests, 0);
  assert.equal(z.rates.bookingConversionRate, null);
  assert.equal(z.payments.grossPaymentsCollectedCents, 0);
});

test('query parsing: inclusive end date, defaults, limits', () => {
  const now = new Date('2026-12-30T15:00:00Z');
  const d = parseMetricsQuery({}, now);
  assert.equal(d.to.toISOString(), '2026-12-31T00:00:00.000Z');
  assert.equal(d.from.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(parseMetricsQuery({ from: '2026-12-01', to: '2026-12-15', observationDays: '14' }, now).observationDays, 14);
  assert.ok(parseMetricsQuery({ from: '2026-12-20', to: '2026-12-01' }, now).error);
  assert.ok(parseMetricsQuery({ from: '2024-01-01', to: '2026-12-01' }, now).error);
  assert.equal(parseMetricsQuery({ observationDays: '999' }, now).observationDays, 7);
});
