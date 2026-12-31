import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskEmail } from '../maskEmail.js';
import { normalizePlace, usviRoute, DEPARTURE_PORT } from '../usviDestinations.js';

test('maskEmail: recognizable, never the full address', () => {
  assert.equal(maskEmail('jordan.smith@gmail.com'), 'j•••h@gmail.com');
  assert.equal(maskEmail(' Jo@Example.COM '), 'J•••@example.com');
  assert.equal(maskEmail('a@b.co'), 'a•••@b.co');
  assert.equal(maskEmail('customer@example.com').includes('customer'), false);
  for (const bad of [null, undefined, '', 'nope', '@x.com', 'a@', 'a@b', 'a b@c.com', `${'x'.repeat(250)}@c.com`]) assert.equal(maskEmail(bad), null, String(bad));
});

test('USVI: only deliveries to VI get route details', () => {
  assert.equal(usviRoute({ deliveryCity: 'Tampa', deliveryState: 'FL' }), null);
  assert.equal(usviRoute({ deliveryCity: 'St. Thomas', deliveryState: 'PR' }), null);
});

test('USVI: islands identified only from USPS place names, with the right arrival port', () => {
  const cases = [
    ['St. Thomas', 'St. Thomas', 'Crown Bay, St. Thomas', false],
    ['Charlotte Amalie', 'St. Thomas', 'Crown Bay, St. Thomas', false],
    ['saint thomas, vi', 'St. Thomas', 'Crown Bay, St. Thomas', false],
    ['St John', 'St. John', 'Crown Bay, St. Thomas', true],
    ['ST. JOHN, USVI', 'St. John', 'Crown Bay, St. Thomas', true],
    ['Christiansted', 'St. Croix', 'Container Port, St. Croix', false],
    ['Frederiksted', 'St. Croix', 'Container Port, St. Croix', false],
    ['Kingshill', 'St. Croix', 'Container Port, St. Croix', false],
    ['St. Croix', 'St. Croix', 'Container Port, St. Croix', false],
  ];
  for (const [city, island, port, via] of cases) {
    assert.deepEqual(usviRoute({ deliveryCity: city, deliveryState: 'vi' }), { identified: true, island, arrivalPort: port, departurePort: DEPARTURE_PORT, viaOtherIsland: via }, city);
  }
});

test('USVI: anything not exactly recognized is not guessed', () => {
  for (const city of ['Red Hook', 'Cruz Bay', 'St Thomas Harbor', 'Thomas', '', null, 'Christiansted Beach']) {
    assert.deepEqual(usviRoute({ deliveryCity: city, deliveryState: 'VI' }), { identified: false, departurePort: DEPARTURE_PORT }, String(city));
  }
});

test('place names are normalized for punctuation, case and a trailing territory name', () => {
  assert.equal(normalizePlace('St. Thomas, U.S. Virgin Islands'), 'st thomas');
  assert.equal(normalizePlace('  Saint  John  '), 'saint john');
});
