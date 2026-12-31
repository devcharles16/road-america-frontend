// U.S. Virgin Islands destinations: which island, and where the customer
// picks up the vehicle after ocean freight.
//
// Island identification uses only exact, normalized USPS-recognized place
// names for U.S. Virgin Islands ZIP codes (St. Thomas 00801-00805, St. John
// 00830-00831, St. Croix 00820-00851). Anything else is "not identified": the
// screen then says our team will confirm the arrival port, never a guess.
//
// Arrival ports (business requirement, 2026-12-30):
//   St. Thomas -> Crown Bay
//   St. John   -> Crown Bay, St. Thomas (no direct vehicle delivery to St. John)
//   St. Croix  -> Container Port
// Mainland departure (owner, 2026-12-30): inland transport priced to Fort
// Lauderdale, Florida; vehicles sail from Port Everglades.

import { isUsviState } from './quoteEligibility.js';

// Inland transport is priced to Fort Lauderdale; vehicles sail from Port Everglades there.
export const DEPARTURE_PORT = 'Port Everglades, Fort Lauderdale, Florida';

const ISLANDS = Object.freeze({
  st_thomas: { island: 'St. Thomas', arrivalPort: 'Crown Bay, St. Thomas', places: ['st thomas', 'saint thomas', 'charlotte amalie'] },
  st_john: { island: 'St. John', arrivalPort: 'Crown Bay, St. Thomas', viaOtherIsland: true, places: ['st john', 'saint john'] },
  st_croix: { island: 'St. Croix', arrivalPort: 'Container Port, St. Croix', places: ['st croix', 'saint croix', 'christiansted', 'frederiksted', 'kingshill'] },
});

/** "St. Thomas, VI" -> "st thomas"; punctuation and a trailing VI/USVI removed. */
export function normalizePlace(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\b(?:u\s*s\s*)?(?:v\s*i|virgin\s+islands)\s*$|\busvi\s*$/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Route details for a delivery to the U.S. Virgin Islands, or null when the
 * delivery is not to the U.S. Virgin Islands.
 *   { identified: true, island, arrivalPort, departurePort, viaOtherIsland }
 *   { identified: false, departurePort }
 */
export function usviRoute({ deliveryCity, deliveryState }) {
  if (!isUsviState(deliveryState)) return null;
  const place = normalizePlace(deliveryCity);
  for (const info of Object.values(ISLANDS)) {
    if (info.places.includes(place)) {
      return { identified: true, island: info.island, arrivalPort: info.arrivalPort, departurePort: DEPARTURE_PORT, viaOtherIsland: Boolean(info.viaOtherIsland) };
    }
  }
  return { identified: false, departurePort: DEPARTURE_PORT };
}
