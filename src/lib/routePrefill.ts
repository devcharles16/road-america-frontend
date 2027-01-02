// Route prefill for /quote from the link's query string. Pure; exported for tests.
//
// Lets a route page (on this site or a partner lead-generation site) link to
//   /quote?pickup_city=Miami&pickup_state=FL&delivery_city=New%20York&delivery_state=NY
// so the visitor does not type the route again. Prefill only sets the form's
// starting values: every location stays editable, and the quote is submitted
// exactly as if the visitor had typed it (same createQuote payload).
//
// Each value is checked on its own and dropped if it is not usable, so a bad
// or tampered link can never put arbitrary text into a quote:
//   - states must be one of the form's own state codes (US_STATES);
//   - cities are 1-60 characters of letters (accents allowed), spaces,
//     periods, apostrophes and hyphens, starting with a letter.
// UTM tags in the same link are left alone; src/lib/attribution.ts reads them.
import { US_STATES } from "../services/states.ts";

export type RoutePrefill = Partial<{
  pickupCity: string;
  pickupState: string;
  deliveryCity: string;
  deliveryState: string;
}>;

export const PREFILL_PARAMS = {
  pickupCity: "pickup_city",
  pickupState: "pickup_state",
  deliveryCity: "delivery_city",
  deliveryState: "delivery_state",
} as const;

const STATE_CODES: ReadonlySet<string> = new Set(US_STATES.map((s) => s.code));
const CITY_RE = /^\p{L}[\p{L} .'’-]{0,59}$/u;

export function cleanCity(value: string | null | undefined): string | undefined {
  const v = (value ?? "").replace(/\s+/g, " ").trim();
  return CITY_RE.test(v) ? v : undefined;
}

export function cleanState(value: string | null | undefined): string | undefined {
  const v = (value ?? "").trim().toUpperCase();
  return STATE_CODES.has(v) ? v : undefined;
}

/** Validated route values from a query string ("?a=b" or "a=b"); unusable values are omitted. */
export function parseRoutePrefill(search: string): RoutePrefill {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return {};
  }
  const out: RoutePrefill = {};
  const pickupCity = cleanCity(params.get(PREFILL_PARAMS.pickupCity));
  const pickupState = cleanState(params.get(PREFILL_PARAMS.pickupState));
  const deliveryCity = cleanCity(params.get(PREFILL_PARAMS.deliveryCity));
  const deliveryState = cleanState(params.get(PREFILL_PARAMS.deliveryState));
  if (pickupCity) out.pickupCity = pickupCity;
  if (pickupState) out.pickupState = pickupState;
  if (deliveryCity) out.deliveryCity = deliveryCity;
  if (deliveryState) out.deliveryState = deliveryState;
  return out;
}

/** Stable identity of a prefill ("" when the link carries no usable route). */
export function routePrefillKey(route: RoutePrefill | undefined): string {
  if (!route) return "";
  const parts = [route.pickupCity, route.pickupState, route.deliveryCity, route.deliveryState];
  return parts.some(Boolean) ? parts.map((p) => p ?? "").join("|") : "";
}

type RouteFields = { pickupCity: string; pickupState: string; deliveryCity: string; deliveryState: string };

/**
 * A new explicit route selection arriving while the form already has values (same-tab
 * navigation to another /quote?… link). Each end is replaced as a unit, city and state together,
 * only if the link names it, so a link that sets just the delivery end keeps the customer's
 * pickup, and a half-valid end can't pair a new city with an old state. Nothing else changes.
 */
export function applyRoutePrefill<T extends RouteFields>(form: T, route: RoutePrefill): T {
  const next = { ...form };
  if (route.pickupCity || route.pickupState) {
    next.pickupCity = route.pickupCity ?? "";
    next.pickupState = route.pickupState ?? "";
  }
  if (route.deliveryCity || route.deliveryState) {
    next.deliveryCity = route.deliveryCity ?? "";
    next.deliveryState = route.deliveryState ?? "";
  }
  return next;
}

/** Builds the /quote link a route page can use. Values are not validated here; /quote validates on arrival. */
export function buildQuotePrefillSearch(route: RoutePrefill, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  for (const [key, name] of Object.entries(PREFILL_PARAMS) as [keyof RoutePrefill, string][]) {
    const v = route[key];
    if (v) params.set(name, v);
  }
  for (const [k, v] of Object.entries(extra)) if (v) params.set(k, v);
  const s = params.toString();
  return s ? `?${s}` : "";
}
