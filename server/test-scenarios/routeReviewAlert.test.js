// Staff email for a booking-details review. Checks the content staff act on: subject, customer,
// reference and revision, the Field / Previous value / Newly submitted value table (triggering
// changes separated from other changes), full special instructions with line breaks, the direct
// admin link, the steps and limits of an approval, and escaping of every customer-entered value.
// Email sending is recorded, not sent.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const sent = [];
mock.module('../utils/email.js', { exports: { sendEmail: async (msg) => { sent.push(msg); return { success: true }; } } });
process.env.ADMIN_ALERT_EMAIL = 'alerts@example.com';
process.env.FRONTEND_URL = 'https://www.example.com';

const { sendRouteChangeReviewAlert } = await import('../notifications/adminAlerts.js');
const { describeReviewChanges } = await import('../utils/bookingReviewChanges.js');

const previous = {
  pickup_address: '100 Example Street', pickup_unit: null, pickup_city: 'Orlando', pickup_state: 'FL', pickup_zip: '32801',
  pickup_contact_name: 'Pat Example', pickup_contact_phone: '5615550123',
  delivery_address: '200 Example Road', delivery_unit: null, delivery_city: 'Tampa', delivery_state: 'FL', delivery_zip: '33602',
  delivery_contact_name: 'Sam Example', delivery_contact_phone: '8505550123',
  vehicle_available_date: '2027-01-02', special_instructions: 'Gate code 1234.\nCall on arrival.',
  status: 'ready_for_payment', revision: 1,
  quoted_pickup_city: 'Orlando', quoted_pickup_state: 'FL', quoted_delivery_city: 'Tampa', quoted_delivery_state: 'FL',
  baseline_pickup_zip: '32801', baseline_delivery_zip: '33602', baseline_vehicle_available_date: '2027-01-02',
  baseline_special_instructions: 'Gate code 1234.\nCall on arrival.',
  approved_pickup_city: null,
};
const submitted = {
  pickupAddress: '100 Example Street', pickupUnit: null, pickupCity: 'Orlando', pickupState: 'FL', pickupZip: '32801',
  pickupContactName: 'Pat Example', pickupContactPhone: '5615550123',
  deliveryAddress: '200 Example Road', deliveryUnit: null, deliveryCity: 'Tampa', deliveryState: 'FL', deliveryZip: '33602',
  deliveryContactName: '<b>Sam</b> Example', deliveryContactPhone: '8505550123',
  vehicleAvailableDate: '2027-01-02',
  specialInstructions: 'Gate code 1234.\nCall on arrival.\n<script>alert(1)</script> Please deliver by a set date & leave items in the car.',
};

async function send(over = {}) {
  sent.length = 0;
  await sendRouteChangeReviewAlert({
    referenceId: 'RA-100918', customerName: 'Jordan <Example>', revision: 2,
    changes: describeReviewChanges(previous, submitted, null),
    previousInstructions: previous.special_instructions, newInstructions: submitted.specialInstructions,
    ...over,
  });
  assert.equal(sent.length, 1);
  return sent[0];
}
const section = (html, title) => {
  const start = html.indexOf(title);
  return start < 0 ? '' : html.slice(start, html.indexOf('</table>', start));
};

beforeEach(() => { process.env.ADMIN_ALERT_EMAIL = 'alerts@example.com'; });

test('subject, recipient, customer, reference and revision', async () => {
  const { to, subject, html } = await send();
  assert.equal(to, 'alerts@example.com');
  assert.equal(subject, 'Booking details need review — RA-100918');
  assert.match(html, /Customer<\/td><td>Jordan &lt;Example&gt;<\/td>/);
  assert.match(html, /Quote reference<\/td><td>RA-100918<\/td>/);
  assert.match(html, /Revision<\/td><td>2<\/td>/);
  assert.match(html, /This email shows revision 2\./);
  assert.match(html, /Always review the latest details in the admin console before approving\./);
});

test('changes table: triggering changes separated from other changes, previous and new values shown', async () => {
  const { html } = await send();
  assert.match(html, /<th[^>]*>Field<\/th>\s*<th[^>]*>Previous value<\/th>\s*<th[^>]*>Newly submitted value<\/th>/);
  const triggered = section(html, 'Changes that triggered review');
  const other = section(html, 'Other changes in this submission');
  assert.match(triggered, /Special instructions/);
  assert.doesNotMatch(triggered, /Delivery contact/);
  assert.match(other, /Delivery contact/);
  assert.match(other, /Sam Example<\/td>/, 'previous value');
  assert.match(other, /&lt;b&gt;Sam&lt;\/b&gt; Example/, 'new value, escaped');
});

test('special instructions shown in full with line breaks, escaped', async () => {
  const { html } = await send();
  const block = html.slice(html.indexOf('Special instructions, in full'));
  assert.match(block, /Gate code 1234\.<br>Call on arrival\.<\/div>/, 'previous, complete');
  assert.match(block, /Gate code 1234\.<br>Call on arrival\.<br>&lt;script&gt;alert\(1\)&lt;\/script&gt; Please deliver by a set date &amp; leave items in the car\.<\/div>/, 'new, complete');
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<b>Sam<\/b>/);
});

test('direct link to the booking, steps for the reviewer, and what approval does not do', async () => {
  const { html } = await send();
  assert.match(html, /href="https:\/\/www\.example\.com\/admin\/bookings\?ref=RA-100918"/);
  for (const text of [
    'Open the booking and review the changes.',
    'Resolve routine detail changes yourself. Escalate pricing exceptions, or any commitment outside established policy, to Amilcar.',
    'select <strong>Approve current details</strong>, then <strong>OK</strong>',
    "Check that the review shows as resolved and that the customer's existing booking link now offers payment authorization.",
    'Monday–Friday, 9 a.m.–4:30 p.m. Eastern',
    'HubSpot and Central Dispatch cannot clear this hold.',
    'Approving the review does not authorize or charge a card, set Booking Confirmed, trigger dispatch, or confirm special requests with a carrier.',
    'Do not present an exact delivery date or a request to leave belongings in the vehicle as guaranteed until it has been confirmed.',
  ]) assert.ok(html.includes(text), `missing: ${text}`);
});

test('first submission: quoted route is the previous value; instructions shown as not previously submitted', async () => {
  const changes = describeReviewChanges(null, { ...submitted, deliveryCity: 'Tallahassee' }, { pickup_city: 'Orlando', pickup_state: 'FL', delivery_city: 'Tampa', delivery_state: 'FL' });
  assert.deepEqual(changes.map((c) => [c.field, c.previous, c.submitted, c.triggered]), [['delivery_city', 'Tampa', 'Tallahassee', true]]);
  const { html } = await send({ revision: 1, changes, previousInstructions: null });
  assert.match(section(html, 'Changes that triggered review'), /Delivery city<\/td>\s*<td[^>]*>Tampa<\/td>\s*<td[^>]*>Tallahassee<\/td>/);
  assert.match(html, /Previous<\/p>\s*<div[^>]*><em>Not previously submitted<\/em><\/div>/);
});

test('update while review is pending is labelled as such', async () => {
  const { html } = await send({ updatedWhilePending: true, revision: 3 });
  assert.match(html, /changed their booking details again while the booking was already waiting for review/);
  assert.match(html, /This email shows revision 3\./);
});

test('missing ADMIN_ALERT_EMAIL sends nothing', async () => {
  sent.length = 0;
  delete process.env.ADMIN_ALERT_EMAIL;
  const r = await sendRouteChangeReviewAlert({ referenceId: 'RA-100918', changes: [] });
  assert.equal(r.success, false);
  assert.equal(sent.length, 0);
});
