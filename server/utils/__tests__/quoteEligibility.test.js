import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  APPROVED_PRICING_STATUS,
  PRICING_INCOMPLETE_STATUS,
  eligiblePackages,
  goldOnlyCompletenessEnabled,
  isApprovedPricingStatus,
  isGoldOnlyDelivery,
  isUsviShipment,
  isUsviState,
  pricingHoldReason,
  stateMarket,
  packageEligibility,
  positiveAmount,
  pricingComplete,
} from '../quoteEligibility.js';

const approvedRow = (over = {}) => ({
  pricing_status: 'approved',
  pickup_state: 'GA',
  delivery_state: 'FL',
  gold_total_price: 598,
  silver_total_price: 412.31,
  silver_paid_to_ra: 61.24,
  silver_paid_to_carrier: 351.07,
  ...over,
});

test('positiveAmount accepts only finite numbers above zero', () => {
  assert.equal(positiveAmount('412.31'), 412.31);
  assert.equal(positiveAmount(5), 5);
  for (const bad of [null, undefined, '', 0, '0', -1, 'abc', NaN, Infinity]) assert.equal(positiveAmount(bad), null, String(bad));
});

test('approval is the exact stored value "approved" only', () => {
  assert.equal(APPROVED_PRICING_STATUS, 'approved');
  assert.equal(isApprovedPricingStatus('approved'), true);
  for (const s of ['Approved', 'APPROVED', ' approved', 'approved ', PRICING_INCOMPLETE_STATUS, 'Review Required', null, undefined, '']) {
    assert.equal(isApprovedPricingStatus(s), false, String(s));
  }
});

test('Gold-only destinations: U.S. Virgin Islands deliveries, any spelling of the code', () => {
  assert.equal(isGoldOnlyDelivery('VI'), true);
  assert.equal(isGoldOnlyDelivery(' vi '), true);
  for (const s of ['FL', 'PR', 'HI', '', null, undefined]) assert.equal(isGoldOnlyDelivery(s), false, String(s));
});

test('pricingComplete: all four positive values, unless Gold-only with the Gold-only rule on', () => {
  const all = { goldTotal: 598, silverTotal: 412.31, silverToRa: 61.24, silverToCarrier: 351.07 };
  assert.equal(pricingComplete(all), true);
  assert.equal(pricingComplete({ ...all, silverToCarrier: null }), false);
  assert.equal(pricingComplete({ ...all, silverTotal: 0 }), false);
  assert.equal(pricingComplete({ ...all, goldTotal: -5 }), false);
  const goldOnlyValues = { goldTotal: 2100 };
  assert.equal(pricingComplete(goldOnlyValues, { goldOnly: true }), false, 'rule off: Gold-only still needs all four');
  assert.equal(pricingComplete(goldOnlyValues, { goldOnly: true, goldOnlyNeedsGoldOnly: true }), true);
  assert.equal(pricingComplete({ goldTotal: null }, { goldOnly: true, goldOnlyNeedsGoldOnly: true }), false);
  assert.equal(pricingComplete(goldOnlyValues, { goldOnly: false, goldOnlyNeedsGoldOnly: true }), false, 'the rule never relaxes other quotes');
});

test('Gold-only completeness switch is off unless explicitly "true"', () => {
  assert.equal(goldOnlyCompletenessEnabled({}), false);
  assert.equal(goldOnlyCompletenessEnabled({ PRICING_GOLD_ONLY_COMPLETENESS: '1' }), false);
  assert.equal(goldOnlyCompletenessEnabled({ PRICING_GOLD_ONLY_COMPLETENESS: 'TRUE' }), true);
});

test('eligiblePackages: both for an approved mainland quote, none when not approved or incomplete', () => {
  assert.deepEqual(eligiblePackages(approvedRow()), ['silver', 'gold']);
  assert.deepEqual(eligiblePackages(approvedRow({ pricing_status: 'Approved' })), [], 'raw HubSpot value is not an approval');
  assert.deepEqual(eligiblePackages(approvedRow({ pricing_status: PRICING_INCOMPLETE_STATUS })), []);
  assert.deepEqual(eligiblePackages(approvedRow({ pricing_status: null })), []);
  assert.deepEqual(eligiblePackages(approvedRow({ silver_paid_to_carrier: null })), [], 'mainland quotes need all four prices');
  assert.deepEqual(eligiblePackages(approvedRow({ gold_total_price: 0 })), []);
  assert.deepEqual(eligiblePackages(null), []);
});

test('USVI hold: every USVI spelling, delivery or pickup, gets no package; no environment value lifts it', () => {
  const spellings = ['VI', 'vi', ' VI ', 'USVI', 'U.S. Virgin Islands', 'US Virgin Islands', 'Virgin Islands', 'United States Virgin Islands', 'U.S.V.I.'];
  for (const v of spellings) {
    assert.equal(isUsviState(v), true, v);
    assert.deepEqual(eligiblePackages(approvedRow({ delivery_state: v })), [], v);
    assert.deepEqual(eligiblePackages(approvedRow({ delivery_state: 'FL', pickup_state: v })), [], 'pickup ' + v);
    assert.deepEqual(packageEligibility(approvedRow({ delivery_state: v }), 'gold'), { eligible: false, reason: 'usvi_review', goldOnly: true }, v);
  }
  for (const v of ['true', 'TRUE', '1', 'yes']) {
    process.env.USVI_PRICING_VERIFIED = v;
    assert.deepEqual(eligiblePackages(approvedRow({ delivery_state: 'VI' })), [], v);
  }
  delete process.env.USVI_PRICING_VERIFIED;
  assert.equal(packageEligibility(approvedRow({ delivery_state: 'VI', pricing_status: 'Review Required' }), 'gold').reason, 'not_approved');
  assert.equal(isUsviShipment({ delivery_state: 'FL', pickup_state: 'GA' }), false);
});

test('USVI recognition never matches mainland states or partial names', () => {
  for (const v of ['VA', 'WV', 'Virginia', 'West Virginia', 'Virgin', 'PR', 'Puerto Rico', 'HI', 'British Virgin Islands', 'BVI', '', null, undefined]) {
    assert.equal(isUsviState(v), false, String(v));
    assert.equal(isGoldOnlyDelivery(v), false, String(v));
  }
  assert.deepEqual(eligiblePackages(approvedRow({ delivery_state: 'VA' })), ['silver', 'gold']);
  assert.deepEqual(eligiblePackages(approvedRow({ delivery_state: 'WV', pickup_state: 'Virginia' })), ['silver', 'gold']);
});

test('packageEligibility explains each refusal (mainland)', () => {
  assert.deepEqual(packageEligibility(approvedRow(), 'silver'), { eligible: true, goldOnly: false });
  assert.equal(packageEligibility(approvedRow(), 'platinum').reason, 'invalid_package');
  assert.equal(packageEligibility(approvedRow({ pricing_status: 'Approved' }), 'gold').reason, 'not_approved');
  assert.equal(packageEligibility(approvedRow({ pricing_status: null }), 'silver').reason, 'not_approved');
});

test('stateMarket: exact normalized matching for each market, mainland and DC', () => {
  const cases = {
    usvi: ['VI', ' vi ', 'U.S. Virgin Islands', 'us virgin islands', 'USVI'],
    puerto_rico: ['PR', 'pr', 'Puerto Rico', '  PUERTO   RICO '],
    hawaii: ['HI', 'hi', 'Hawaii', 'HAWAII', "Hawai'i"],
    mainland: ['GA', 'ga', 'Georgia', 'AK', 'Alaska', 'DC', 'District of Columbia', 'VA', 'West Virginia', 'new york'],
    unrecognized: ['', '   ', null, undefined, 'GU', 'Guam', 'XX', 'Virgin', 'Puerto', 'Hawaiian', 'Hawaii Kai', 'BVI', 'Georgia USA'],
  };
  for (const [market, values] of Object.entries(cases)) {
    for (const v of values) assert.equal(stateMarket(v), market, String(v));
  }
});

test('pricingHoldReason: pickup or delivery in a manual market; missing or unrecognized states fail safe', () => {
  const hold = (pickup_state, delivery_state) => pricingHoldReason({ pickup_state, delivery_state });
  assert.equal(hold('GA', 'FL'), null);
  assert.equal(hold('GA', 'PR'), 'puerto_rico');
  assert.equal(hold('Hawaii', 'CA'), 'hawaii');
  assert.equal(hold('PR', 'VI'), 'usvi', 'delivery market reported first');
  assert.equal(hold('HI', 'PR'), 'puerto_rico');
  assert.equal(hold('GA', null), 'unrecognized_location');
  assert.equal(hold(undefined, 'FL'), 'unrecognized_location');
  assert.equal(hold('VI', 'GU'), 'unrecognized_location', 'an unrecognized state always wins');
  for (const [p, d] of [['GA', 'PR'], ['HI', 'CA'], ['GA', 'GU']]) {
    assert.deepEqual(eligiblePackages(approvedRow({ pickup_state: p, delivery_state: d })), [], p + '>' + d);
  }
  // Puerto Rico and Hawaii use the usual review refusal; only USVI has its own message.
  assert.equal(packageEligibility(approvedRow({ delivery_state: 'PR' }), 'gold').reason, 'not_approved');
  assert.equal(packageEligibility(approvedRow({ pickup_state: 'HI' }), 'silver').reason, 'not_approved');
  // Gold-only stays a USVI-delivery rule.
  assert.equal(isGoldOnlyDelivery('PR'), false);
  assert.equal(isGoldOnlyDelivery('HI'), false);
});
