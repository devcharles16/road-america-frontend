// One place for "is this quote approved, and which packages may the customer
// book?" Used by the pricing sync (hubspotSyncRouter.js), every booking
// route (bookingRouter.js) and the quote status endpoint (quoteStatusRouter.js),
// so the three can never disagree.
//
// Nothing here computes, adjusts or rounds a price. Prices come only from the
// HubSpot pricing sync; this module decides only whether the stored values are
// complete and valid enough to offer a package.

export const PACKAGES = Object.freeze(['silver', 'gold']);

// The only value of quotes.pricing_status that means "approved and bookable".
// The sync writes exactly this string, and only when the pricing is complete.
// Compared exactly (not case-insensitively): any other spelling, including a
// raw "Approved" copied from HubSpot, is not an approval.
export const APPROVED_PRICING_STATUS = 'approved';

// Written by the sync when HubSpot says Approved but the pricing the quote
// needs is missing or invalid. Never bookable; staff resolve it in HubSpot.
export const PRICING_INCOMPLETE_STATUS = 'pricing_incomplete';

// Deliveries to these states are Gold only: no Silver price is offered,
// shown or bookable. U.S. Virgin Islands per the management requirement
// (deliveries only). Recognition: isUsviState (any accepted spelling).
export const GOLD_ONLY_DELIVERY_STATES = Object.freeze(['VI']);

/** A stored or received price: a finite number greater than zero, otherwise null. */
export function positiveAmount(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** True when the quote's delivery state is a Gold-only destination. */
export function isGoldOnlyDelivery(deliveryState) {
  return isUsviState(deliveryState);
}

export function isApprovedPricingStatus(status) {
  return status === APPROVED_PRICING_STATUS;
}

/**
 * Whether the received or stored prices are complete for this quote.
 * Gold-only quotes need the Gold total only when `goldOnlyNeedsGoldOnly` is
 * true; otherwise (and for every other quote) all four values are required,
 * which is the rule the sync has always applied.
 */
export function pricingComplete({ goldTotal, silverTotal, silverToRa, silverToCarrier }, { goldOnly = false, goldOnlyNeedsGoldOnly = false } = {}) {
  const gold = positiveAmount(goldTotal) != null;
  if (goldOnly && goldOnlyNeedsGoldOnly) return gold;
  return gold
    && positiveAmount(silverTotal) != null
    && positiveAmount(silverToRa) != null
    && positiveAmount(silverToCarrier) != null;
}

/**
 * Feature switch for the Gold-only completeness rule in the pricing sync.
 * Off by default: a Gold-only quote still needs all four prices to be
 * approved, exactly as before, so no quote that HubSpot currently fails to
 * email starts receiving one until the email template shows Gold only.
 * Turning it on (PRICING_GOLD_ONLY_COMPLETENESS=true) is an environment
 * change that needs approval.
 */
export function goldOnlyCompletenessEnabled(env = process.env) {
  return String(env.PRICING_GOLD_ONLY_COMPLETENESS || '').trim().toLowerCase() === 'true';
}

/**
 * MANUAL-MARKET PRICING SAFEGUARD (owner requirements, 2026-12-30/31).
 * Quotes to or from the U.S. Virgin Islands, Puerto Rico or Hawaii are quoted
 * manually until each market's own automation project is finished. No price
 * is offered, shown or newly authorized online for them, for a pickup or a
 * delivery: they go to manual review. A quote whose pickup or delivery state
 * is missing or not recognized is held the same way (fail safe). Stored
 * prices are never changed; the hold applies only when they are read, so it
 * holds even when HubSpot has calculated prices, the status is Approved,
 * booking links were issued earlier or a sync is repeated.
 *
 * Each market is enabled on its own, and only through MARKET_PRICE_VERIFIED
 * below: a per-quote check that the stored total came from that market's
 * verified HubSpot mapping. Every entry is false today. There is deliberately
 * no environment switch and no date rule, so historical prices can never
 * become bookable at once, and enabling one market never enables another.
 * HubSpot stays the only source of prices; nothing here computes one.
 *
 * The only online payment step still allowed on a held quote is renewing the
 * card authorization of a booking Stripe already authorized, at the amount
 * accepted then (bookingRouter.js, heldConfirmedRenewal).
 */
const normalizeStateValue = (value) =>
  String(value ?? '').toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();

// Manually quoted markets: the values that name each one, after normalization
// (lower case; periods and commas turned into spaces). Exact matches only.
export const MANUAL_MARKETS = Object.freeze({
  usvi: Object.freeze(['vi', 'usvi', 'u s v i', 'virgin islands', 'us virgin islands', 'u s virgin islands', 'united states virgin islands']),
  puerto_rico: Object.freeze(['pr', 'puerto rico']),
  hawaii: Object.freeze(['hi', 'hawaii', "hawai'i", 'hawai\u02bbi']),
});

// Per-market, per-quote proof that the stored price is verified for online
// booking. No market is automated yet. A market's automation project replaces
// its own entry (after approval); the others stay false.
const MARKET_PRICE_VERIFIED = Object.freeze({
  usvi: () => false,
  puerto_rico: () => false,
  hawaii: () => false,
});

// Mainland states and DC (Hawaii is a manual market), as code and full name.
const MAINLAND_STATES = Object.freeze({
  AL: 'alabama', AK: 'alaska', AZ: 'arizona', AR: 'arkansas', CA: 'california', CO: 'colorado',
  CT: 'connecticut', DE: 'delaware', FL: 'florida', GA: 'georgia', ID: 'idaho', IL: 'illinois',
  IN: 'indiana', IA: 'iowa', KS: 'kansas', KY: 'kentucky', LA: 'louisiana', ME: 'maine',
  MD: 'maryland', MA: 'massachusetts', MI: 'michigan', MN: 'minnesota', MS: 'mississippi',
  MO: 'missouri', MT: 'montana', NE: 'nebraska', NV: 'nevada', NH: 'new hampshire',
  NJ: 'new jersey', NM: 'new mexico', NY: 'new york', NC: 'north carolina', ND: 'north dakota',
  OH: 'ohio', OK: 'oklahoma', OR: 'oregon', PA: 'pennsylvania', RI: 'rhode island',
  SC: 'south carolina', SD: 'south dakota', TN: 'tennessee', TX: 'texas', UT: 'utah',
  VT: 'vermont', VA: 'virginia', WA: 'washington', WV: 'west virginia', WI: 'wisconsin',
  WY: 'wyoming', DC: 'district of columbia',
});
const MAINLAND_VALUES = new Set(Object.entries(MAINLAND_STATES).flatMap(([code, name]) => [code.toLowerCase(), name]));

/** 'mainland', a manual market key ('usvi' | 'puerto_rico' | 'hawaii'), or 'unrecognized'. */
export function stateMarket(value) {
  const v = normalizeStateValue(value);
  if (!v) return 'unrecognized';
  if (MAINLAND_VALUES.has(v)) return 'mainland';
  for (const [market, values] of Object.entries(MANUAL_MARKETS)) if (values.includes(v)) return market;
  return 'unrecognized';
}

/** True when a stored state value names the U.S. Virgin Islands. */
export function isUsviState(value) {
  return stateMarket(value) === 'usvi';
}

/** True when the pickup or the delivery is in the U.S. Virgin Islands. */
export function isUsviShipment(row) {
  return isUsviState(row?.delivery_state) || isUsviState(row?.pickup_state);
}

/**
 * Why this quote's price is held for manual review, or null when it is not:
 *   'usvi' | 'puerto_rico' | 'hawaii' | 'unrecognized_location'
 * An unrecognized or missing state wins (it can never be verified); otherwise
 * the first market (delivery, then pickup) whose price is not verified.
 */
export function pricingHoldReason(row) {
  const markets = [stateMarket(row?.delivery_state), stateMarket(row?.pickup_state)];
  if (markets.includes('unrecognized')) return 'unrecognized_location';
  for (const m of markets) {
    if (m !== 'mainland' && !MARKET_PRICE_VERIFIED[m](row)) return m;
  }
  return null;
}

/** True when this quote's price is held for manual review. */
export function pricingHeld(row) {
  return pricingHoldReason(row) !== null;
}

/**
 * The packages a customer may see and book for a `quotes` row (database
 * column names). Empty unless the quote is approved with complete pricing.
 */
export function eligiblePackages(row) {
  if (!row || !isApprovedPricingStatus(row.pricing_status)) return [];
  if (pricingHeld(row)) return [];
  const goldOnly = isGoldOnlyDelivery(row.delivery_state);
  const values = {
    goldTotal: row.gold_total_price,
    silverTotal: row.silver_total_price,
    silverToRa: row.silver_paid_to_ra,
    silverToCarrier: row.silver_paid_to_carrier,
  };
  if (goldOnly) return positiveAmount(values.goldTotal) != null ? ['gold'] : [];
  return pricingComplete(values) ? ['silver', 'gold'] : [];
}

// Customer-facing messages. Kept here so every route says the same thing.
export const ELIGIBILITY_MESSAGES = Object.freeze({
  not_approved: 'This quote requires review. Please contact our team.',
  gold_only: 'Silver is not available for shipments to the U.S. Virgin Islands. Please continue with the Gold All-Inclusive option.',
  invalid_package: 'Invalid package.',
  usvi_review: 'Our team is reviewing the price for your U.S. Virgin Islands shipment and will contact you to complete your booking. Questions? Call (754) 600-5772.',
});

/**
 * Whether `pkg` may be offered or booked for this row.
 * Returns { eligible: true } or { eligible: false, reason, goldOnly }.
 *   reason: 'invalid_package' | 'not_approved' | 'gold_only' | 'usvi_review'
 */
export function packageEligibility(row, pkg) {
  const goldOnly = isGoldOnlyDelivery(row?.delivery_state);
  if (!PACKAGES.includes(pkg)) return { eligible: false, reason: 'invalid_package', goldOnly };
  const eligible = eligiblePackages(row);
  if (eligible.includes(pkg)) return { eligible: true, goldOnly };
  // Held for manual review: the USVI message for USVI, the usual review message otherwise.
  const hold = pricingHoldReason(row);
  if (isApprovedPricingStatus(row?.pricing_status) && hold) return { eligible: false, reason: hold === 'usvi' ? 'usvi_review' : 'not_approved', goldOnly };
  if (goldOnly && pkg === 'silver' && eligible.includes('gold')) return { eligible: false, reason: 'gold_only', goldOnly };
  return { eligible: false, reason: 'not_approved', goldOnly };
}
