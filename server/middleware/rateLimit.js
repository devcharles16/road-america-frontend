// Small in-memory rate limiter for public endpoints (tracking, booking
// lookups, quote notifications).
//
// Client key: see server/utils/clientIp.js (trusted proxy information only).
// Limits are per server instance; if the backend is ever scaled to several
// instances, move this to a shared store.
//
// Kill switch (no redeploy needed): set RATE_LIMIT_DISABLED=true in the
// Render environment to turn all limits off.

import { directClientKey, bookingClientKey } from "../utils/clientIp.js";

// Kept for compatibility with existing imports/tests.
export const ipKey = directClientKey;
export const bookingKey = (req) => bookingClientKey(req);

export function createRateLimiter({ name, windowMs, max, now = () => Date.now(), keyFn = ipKey, env = process.env }) {
  const hits = new Map(); // key -> timestamps within the window
  let lastSweep = now();

  function sweep(t) {
    if (t - lastSweep < windowMs) return;
    lastSweep = t;
    for (const [key, times] of hits) {
      const kept = times.filter((x) => t - x < windowMs);
      if (kept.length) hits.set(key, kept);
      else hits.delete(key);
    }
  }

  const middleware = (req, res, next) => {
    if (String(env.RATE_LIMIT_DISABLED || "").toLowerCase() === "true") return next();
    const t = now();
    sweep(t);
    const key = keyFn(req);
    const times = (hits.get(key) || []).filter((x) => t - x < windowMs);
    if (times.length >= max) {
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (t - times[0])) / 1000));
      res.set("Retry-After", String(retryAfterSec));
      console.warn(`[rate-limit] ${name}: limit of ${max} per ${windowMs / 60000} min reached for ${key}`);
      return res.status(429).json({ error: "Too many requests. Please wait a few minutes and try again." });
    }
    times.push(t);
    hits.set(key, times);
    return next();
  };
  middleware.reset = () => hits.clear();
  return middleware;
}

const TEN_MINUTES = 10 * 60 * 1000;
// Public tracking: reference + email lookups.
export const trackingLimiter = createRateLimiter({ name: "tracking", windowMs: TEN_MINUTES, max: 30 });
// Booking lookups that accept a reference + email.
export const bookingEmailLookupLimiter = createRateLimiter({ name: "booking-email-lookup", windowMs: TEN_MINUTES, max: 20, keyFn: bookingKey });
// Booking-link (token) endpoints, including payment-status polling.
export const bookingTokenLimiter = createRateLimiter({ name: "booking-token", windowMs: TEN_MINUTES, max: 120, keyFn: bookingKey });
// Quote confirmation-screen status checks. The screen polls at most about 80
// times per quote (5 s, then 10 s, stopping at 10 minutes); this allows a
// couple of quotes from one address without blocking a real customer.
export const quoteStatusLimiter = createRateLimiter({ name: "quote-status", windowMs: TEN_MINUTES, max: 200, keyFn: bookingKey });
// Customer-journey analytics beacons from the confirmation screen and booking page.
export const journeyEventLimiter = createRateLimiter({ name: "journey-events", windowMs: TEN_MINUTES, max: 120, keyFn: bookingKey });
// Quote notification trigger (one legitimate call per quote).
export const quoteNotificationLimiter = createRateLimiter({ name: "quote-notification", windowMs: TEN_MINUTES, max: 10 });
