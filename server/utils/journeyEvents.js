// First-party customer journey analytics (table: journey_events, see
// journey_events_setup.sql).
//
// Rules:
//   * Never interrupts the customer: recordJourneyEvent() never throws and
//     callers never wait on it for their response. If the table is missing,
//     the database is down or JOURNEY_ANALYTICS_DISABLED=true, nothing is
//     recorded and nothing else changes.
//   * Privacy: events are keyed by a pseudonymous journey id (HMAC of the
//     quote reference with a derived server key). No name, email, phone,
//     address, IP address or user-agent string is stored. Details are
//     allow-listed per event and size-limited.
//   * Idempotent: every row carries a deterministic dedupe_key with a unique
//     constraint, so retries, duplicate webhooks and repeated page loads
//     never inflate the numbers. Milestones are recorded once per journey.
import crypto from 'node:crypto';
import supabase from '../supabaseClient.js';
import { deriveKey } from './quoteStatusToken.js';

export const CHANNELS = Object.freeze(['web', 'email', 'unknown']);
export const DEVICES = Object.freeze(['mobile', 'tablet', 'desktop', 'unknown']);

const str = (max) => (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const int = (min, max) => (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
};
const oneOf = (...values) => (v) => (values.includes(v) ? v : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const WAIT_BUCKETS = ['0-30s', '30-60s', '1-2m', '2-3m', '3-5m', '5-10m', '10m+'];
const SCREEN_STATES = ['in_progress', 'approved', 'review', 'booked', 'expired', 'invalid', 'timeout', 'error', 'unavailable'];

const ATTRIBUTION = {
  utm_source: str(100), utm_medium: str(100), utm_campaign: str(150), utm_term: str(100), utm_content: str(100),
  referrer_host: str(120), landing_path: str(200), click_id: oneOf('google', 'meta', 'microsoft'),
  first_seen_days_ago: int(0, 400),
};

// Every event the system records. `once`: at most one row per journey.
// `source`: who may record it. `details`: the only detail keys kept.
export const EVENTS = Object.freeze({
  // --- server: authoritative milestones ---
  quote_submitted: { source: 'server', once: true, details: { ...ATTRIBUTION, transport_type: str(40), gold_only: bool } },
  pricing_approved: { source: 'server', once: true, details: { gold_only: bool } },
  pricing_review: { source: 'server', once: true, details: { kind: oneOf('review', 'incomplete', 'usvi_hold', 'puerto_rico_hold', 'hawaii_hold', 'location_hold') } },
  booking_opened: { source: 'server', once: false, details: { via: oneOf('link', 'reference_lookup') } },
  package_selected: { source: 'server', once: true, details: {} },
  // Booking page steps reached (recorded by the server for a valid booking link).
  booking_pickup_started: { source: 'server', once: true, details: {} },
  booking_delivery_started: { source: 'server', once: true, details: {} },
  booking_details_submitted: { source: 'server', once: true, details: { review_required: bool } },
  checkout_started: { source: 'server', once: false, details: { amount_cents: int(1, 10_000_000) } },
  payment_authorized: { source: 'server', once: true, details: { amount_cents: int(1, 10_000_000) } },
  booking_completed: { source: 'server', once: true, details: {} },
  payment_failed: { source: 'server', once: false, details: { stage: oneOf('checkout', 'capture') } },
  payment_captured: { source: 'server', once: true, details: { amount_cents: int(1, 10_000_000) } },
  booking_canceled: { source: 'server', once: true, details: {} },
  status_error: { source: 'server', once: false, details: {} },
  booking_api_error: { source: 'server', once: false, details: { route: oneOf('lookup', 'confirm', 'details', 'checkout') } },
  // --- browser: what the customer saw and did on the confirmation screen ---
  confirmation_shown: { source: 'browser', once: true, details: { has_status: bool } },
  prices_viewed: { source: 'browser', once: true, details: { options: int(1, 2), elapsed_s: int(0, 86_400) } },
  // The compact Silver/Gold comparison shown above the cards on small screens.
  price_summary_viewed: { source: 'browser', once: true, details: { options: int(1, 2), elapsed_s: int(0, 86_400) } },
  // A detailed package card; once per package per quote.
  package_card_viewed: { source: 'browser', once: false, oncePerPackage: true, details: { elapsed_s: int(0, 86_400) } },
  page_left: { source: 'browser', once: false, details: { state: oneOf(...SCREEN_STATES), wait_bucket: oneOf(...WAIT_BUCKETS), elapsed_s: int(0, 86_400) } },
  page_returned: { source: 'browser', once: false, details: { state: oneOf(...SCREEN_STATES), away_s: int(0, 86_400) } },
  screen_closed: { source: 'browser', once: false, details: { state: oneOf(...SCREEN_STATES), wait_bucket: oneOf(...WAIT_BUCKETS), elapsed_s: int(0, 86_400) } },
  book_clicked: { source: 'browser', once: false, details: {} },
  continue_clicked: { source: 'browser', once: false, details: {} },
  review_shown: { source: 'browser', once: true, details: {} },
  timeout_shown: { source: 'browser', once: true, details: {} },
  error_shown: { source: 'browser', once: false, details: {} },
});

export const BROWSER_EVENTS = Object.freeze(Object.keys(EVENTS).filter((e) => EVENTS[e].source === 'browser'));

/** Pseudonymous, stable id for a quote reference (32 hex chars). Never reversible without the server key. */
export function journeyIdFor(referenceId, env = process.env) {
  return crypto.createHmac('sha256', deriveKey('ra-journey-id-v1', env)).update(String(referenceId)).digest('hex').slice(0, 32);
}

/** Coarse device class from a user-agent string. Only the class is stored. */
export function deviceClass(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return 'unknown';
  if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|iPod|Android|BlackBerry|IEMobile|Opera Mini/i.test(ua)) return 'mobile';
  return 'desktop';
}

/** 'web' | 'email' | 'unknown' from a ?src= value. Anything unrecognized is unknown, never assumed. */
export function channelFrom(src) {
  const s = String(src ?? '').trim().toLowerCase();
  return s === 'web' || s === 'email' ? s : 'unknown';
}

/** Keeps only the allow-listed detail keys for this event, with validated values. */
export function sanitizeDetail(event, detail) {
  const spec = EVENTS[event]?.details || {};
  const out = {};
  if (!detail || typeof detail !== 'object') return out;
  for (const [key, check] of Object.entries(spec)) {
    const v = check(detail[key]);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

/** Attribution sent with a new quote, reduced to the allow-listed fields. */
export function sanitizeAttribution(input) {
  return sanitizeDetail('quote_submitted', input && typeof input === 'object' ? input : {});
}

export function buildDedupeKey(journeyId, event, suffix, pkg) {
  if (EVENTS[event]?.once) return `${journeyId}:${event}`;
  if (EVENTS[event]?.oncePerPackage) return `${journeyId}:${event}:${pkg === 'silver' || pkg === 'gold' ? pkg : 'none'}`;
  const s = String(suffix ?? '').replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 80) || String(Date.now());
  return `${journeyId}:${event}:${s}`;
}

export function analyticsDisabled(env = process.env) {
  return String(env.JOURNEY_ANALYTICS_DISABLED || '').trim().toLowerCase() === 'true';
}

// Logged once per failure kind per process, so an unavailable table never floods the logs.
const warned = new Set();
function warnOnce(kind, message) {
  if (warned.has(kind)) return;
  warned.add(kind);
  console.warn(`[journey] ${message}`);
}

const pending = new Set();

/**
 * Builds the journey_events row for an event, or null if it isn't allowed.
 * Exported for tests.
 */
export function buildJourneyRow(referenceId, event, { source, channel, pkg, device, detail, dedupeSuffix, occurredAt, env = process.env } = {}) {
  const spec = EVENTS[event];
  if (!spec || !/^RA-\d{5,12}$/.test(String(referenceId || ''))) return null;
  const rowSource = source || spec.source;
  if (rowSource !== spec.source) return null;
  if (spec.oncePerPackage && pkg !== 'silver' && pkg !== 'gold') return null;
  const journeyId = journeyIdFor(referenceId, env);
  return {
    journey_id: journeyId,
    event,
    source: rowSource,
    occurred_at: (occurredAt instanceof Date ? occurredAt : new Date()).toISOString(),
    channel: channel ? channelFrom(channel) : null,
    package: pkg === 'silver' || pkg === 'gold' ? pkg : null,
    device: DEVICES.includes(device) ? device : null,
    detail: sanitizeDetail(event, detail),
    dedupe_key: buildDedupeKey(journeyId, event, dedupeSuffix, pkg),
  };
}

/**
 * Records one journey event. Never throws, never blocks a response: call it
 * without awaiting (the returned promise always resolves to true/false).
 */
export function recordJourneyEvent(referenceId, event, options = {}) {
  if (analyticsDisabled(options.env)) return Promise.resolve(false);
  let row;
  try {
    row = buildJourneyRow(referenceId, event, options);
  } catch (err) {
    warnOnce('build', `event not recorded (${err?.message || 'build failed'})`);
    return Promise.resolve(false);
  }
  if (!row) return Promise.resolve(false);
  const p = (async () => {
    try {
      const { error } = await supabase.from('journey_events').upsert(row, { onConflict: 'dedupe_key', ignoreDuplicates: true });
      if (error) {
        warnOnce(`db:${error.code || 'x'}`, `event not recorded (${error.code || 'error'}: ${String(error.message || '').slice(0, 120)})`);
        return false;
      }
      return true;
    } catch (err) {
      warnOnce('throw', `event not recorded (${String(err?.message || err).slice(0, 120)})`);
      return false;
    }
  })();
  pending.add(p);
  p.finally(() => pending.delete(p));
  return p;
}

/** Waits for every event recorded so far (tests only). */
export async function flushJourneyEvents() {
  while (pending.size) await Promise.allSettled([...pending]);
}
