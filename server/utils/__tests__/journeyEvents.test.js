import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.BOOKING_LINK_SECRET = 'unit-test-secret-only';
const {
  BROWSER_EVENTS, EVENTS, buildDedupeKey, buildJourneyRow, channelFrom, deviceClass, journeyIdFor, sanitizeAttribution, sanitizeDetail, analyticsDisabled,
} = await import('../journeyEvents.js');

test('journey id: stable, 32 hex chars, differs per reference and does not contain the reference', () => {
  const a = journeyIdFor('RA-100001');
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.equal(journeyIdFor('RA-100001'), a);
  assert.notEqual(journeyIdFor('RA-100002'), a);
  assert.equal(a.includes('100001'), false);
  assert.notEqual(journeyIdFor('RA-100001', { BOOKING_LINK_SECRET: 'other' }), a, 'keyed by the server secret');
});

test('device class only', () => {
  assert.equal(deviceClass('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148'), 'mobile');
  assert.equal(deviceClass('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36'), 'mobile');
  assert.equal(deviceClass('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)'), 'tablet');
  assert.equal(deviceClass('Mozilla/5.0 (Linux; Android 14; SM-X710) Safari/537.36'), 'tablet');
  assert.equal(deviceClass('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0'), 'desktop');
  assert.equal(deviceClass(''), 'unknown');
});

test('channel: web and email only when stated; anything else is unknown, never assumed email', () => {
  assert.equal(channelFrom('web'), 'web');
  assert.equal(channelFrom('EMAIL'), 'email');
  for (const v of [undefined, null, '', 'sms', 'hubspot', 'web2']) assert.equal(channelFrom(v), 'unknown', String(v));
});

test('details are allow-listed per event: personal or unexpected fields are dropped', () => {
  const d = sanitizeAttribution({
    utm_source: 'google', utm_campaign: 'x'.repeat(500), referrer_host: 'facebook.com', landing_path: '/quote',
    click_id: 'google', email: 'a@b.c', phone: '555', name: 'Jordan', gclid: 'abc123', ip: '1.2.3.4', first_seen_days_ago: 3,
  });
  assert.deepEqual(Object.keys(d).sort(), ['click_id', 'first_seen_days_ago', 'landing_path', 'referrer_host', 'utm_campaign', 'utm_source']);
  assert.equal(d.utm_campaign.length, 150);
  assert.deepEqual(sanitizeDetail('page_left', { state: 'in_progress', wait_bucket: '1-2m', elapsed_s: 75, extra: 'x' }), { state: 'in_progress', wait_bucket: '1-2m', elapsed_s: 75 });
  assert.deepEqual(sanitizeDetail('page_left', { state: 'hacked', wait_bucket: 'forever', elapsed_s: -1 }), {});
  assert.deepEqual(sanitizeDetail('unknown_event', { a: 1 }), {});
  assert.deepEqual(sanitizeDetail('payment_authorized', { amount_cents: '6124', card: '4242' }), { amount_cents: 6124 });
});

test('dedupe keys: milestones once per journey; repeatable events by their own id', () => {
  const j = journeyIdFor('RA-100001');
  assert.equal(buildDedupeKey(j, 'prices_viewed', 'a'), `${j}:prices_viewed`);
  assert.equal(buildDedupeKey(j, 'prices_viewed', 'b'), `${j}:prices_viewed`);
  assert.equal(buildDedupeKey(j, 'page_left', 'id1'), `${j}:page_left:id1`);
  assert.notEqual(buildDedupeKey(j, 'page_left', 'id1'), buildDedupeKey(j, 'page_left', 'id2'));
  for (const e of ['quote_submitted', 'pricing_approved', 'package_selected', 'payment_authorized', 'booking_completed', 'payment_captured', 'booking_canceled']) {
    assert.equal(EVENTS[e].once, true, e);
  }
});

test('rows: never the reference itself; browsers cannot record server events', () => {
  const row = buildJourneyRow('RA-100001', 'pricing_approved', { detail: { gold_only: false } });
  assert.equal(JSON.stringify(row).includes('RA-100001'), false);
  assert.equal(row.source, 'server');
  assert.equal(buildJourneyRow('RA-100001', 'payment_authorized', { source: 'browser' }), null);
  assert.equal(buildJourneyRow('RA-100001', 'nope'), null);
  assert.equal(buildJourneyRow('not-a-ref', 'prices_viewed', { source: 'browser' }), null);
  assert.ok(BROWSER_EVENTS.includes('prices_viewed'));
  assert.equal(BROWSER_EVENTS.includes('payment_captured'), false);
  const b = buildJourneyRow('RA-100001', 'book_clicked', { source: 'browser', channel: 'web', pkg: 'gold', device: 'mobile' });
  assert.deepEqual([b.channel, b.package, b.device], ['web', 'gold', 'mobile']);
  const odd = buildJourneyRow('RA-100001', 'book_clicked', { source: 'browser', channel: 'x', pkg: 'platinum', device: 'fridge' });
  assert.deepEqual([odd.channel, odd.package, odd.device], ['unknown', null, null]);
});

test('kill switch', () => {
  assert.equal(analyticsDisabled({}), false);
  assert.equal(analyticsDisabled({ JOURNEY_ANALYTICS_DISABLED: 'true' }), true);
});
