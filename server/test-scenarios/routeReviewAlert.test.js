// Staff alert for a booking-details review: points staff to the only place the hold can be
// released (Admin → Bookings → Approve current details) and escapes customer-typed text.
// Email sending is recorded, not sent.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const sent = [];
mock.module('../utils/email.js', { exports: { sendEmail: async (msg) => { sent.push(msg); return { success: true }; } } });
process.env.ADMIN_ALERT_EMAIL = 'alerts@example.com';
process.env.FRONTEND_URL = 'https://www.example.com';

const { sendRouteChangeReviewAlert } = await import('../notifications/adminAlerts.js');

test('alert names the admin release procedure and escapes customer text', async () => {
  await sendRouteChangeReviewAlert({
    referenceId: 'RA-100918',
    pickup: 'Orlando, FL 32803',
    delivery: '<img src=x onerror=alert(1)>Tampa, FL 33602',
  });
  assert.equal(sent.length, 1);
  const { to, subject, html } = sent[0];
  assert.equal(to, 'alerts@example.com');
  assert.equal(subject, '⚠️ Booking details need review — RA-100918');
  assert.match(html, /href="https:\/\/www\.example\.com\/admin\/bookings"/);
  assert.match(html, /Approve current details/);
  assert.match(html, /special instructions/);
  assert.match(html, /HubSpot and Central Dispatch cannot clear this hold/);
  assert.doesNotMatch(html, /resolves it in HubSpot\/Central Dispatch/, 'old, wrong instruction removed');
  assert.doesNotMatch(html, /<img/, 'customer text is escaped');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;Tampa, FL 33602/);
  assert.match(html, /Orlando, FL 32803/);
});

test('missing ADMIN_ALERT_EMAIL sends nothing', async () => {
  const before = sent.length;
  delete process.env.ADMIN_ALERT_EMAIL;
  const r = await sendRouteChangeReviewAlert({ referenceId: 'RA-100918', pickup: 'a', delivery: 'b' });
  assert.equal(r.success, false);
  assert.equal(sent.length, before);
  process.env.ADMIN_ALERT_EMAIL = 'alerts@example.com';
});
