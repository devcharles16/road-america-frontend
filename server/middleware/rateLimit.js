// Small in-memory rate limiter for public endpoints (tracking, booking
// lookups, quote notifications).
//
// Client key: see ipKey / bookingKey below (Express `trust proxy` is set
// for Render's proxy).
// Limits are per server instance; if the backend is ever scaled to several
// instances, move this to a shared store.
//
// Kill switch (no redeploy needed): set RATE_LIMIT_DISABLED=true in the
// Render environment to turn all limits off.

// Direct API calls (tracking, notifications): the connection address only.
export function ipKey(req) {
  return `ip:${req.ip || req.socket?.remoteAddress || "unknown"}`;
}
// /book/* requests arrive through Netlify's proxy, so every visitor would
// otherwise share Netlify's address; use the visitor address Netlify sends.
// (A caller bypassing Netlify could set this header, which only gives them
// their own separate quota on these token/lookup endpoints.)
export function bookingKey(req) {
  const nf = req.headers?.["x-nf-client-connection-ip"];
  if (typeof nf === "string" && nf.trim()) return `nf:${nf.trim()}`;
  return ipKey(req);
}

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
// Quote notification trigger (one legitimate call per quote).
export const quoteNotificationLimiter = createRateLimiter({ name: "quote-notification", windowMs: TEN_MINUTES, max: 10 });
