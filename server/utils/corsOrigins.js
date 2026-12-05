// CORS allow-list for the API.
//
// Origins are matched exactly (no wildcards, no patterns). The list is:
//   - the local dev origins and both production origins (always allowed);
//   - FRONTEND_URL, exactly as before (it is also the base for customer email links,
//     so it must keep pointing at the real website);
//   - CORS_PREVIEW_ORIGIN (optional): ONE extra exact HTTPS origin for a temporary
//     deploy-preview test, e.g. https://deploy-preview-7--newroadamerica.netlify.app
//     Lists, paths, trailing slashes, wildcards, credentials, query strings and non-HTTPS
//     values are rejected and ignored (with a warning); they never widen access.
//     When unset or empty, behavior is identical to before.

export const BASE_ALLOWED_ORIGINS = Object.freeze([
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:4173",
  "https://roadamericatransport.com",
  "https://www.roadamericatransport.com",
]);

/**
 * Validate CORS_PREVIEW_ORIGIN.
 * @returns {{ origin: string|null, error: string|null }} origin is null when unset or invalid.
 */
export function parsePreviewOrigin(raw) {
  if (raw === undefined || raw === null) return { origin: null, error: null };
  const value = String(raw).trim();
  if (value === "") return { origin: null, error: null };

  if (/[\s,;*]/.test(value)) {
    return { origin: null, error: "must be one origin (no spaces, lists or wildcards)" };
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    return { origin: null, error: "is not a valid URL" };
  }
  if (url.protocol !== "https:") {
    return { origin: null, error: "must use https://" };
  }
  // Exact origin only: scheme://host[:port], nothing else. This rejects paths (including a
  // trailing slash), query strings, fragments, user:password@, upper-case hosts and an
  // explicit default port, because each makes the value differ from url.origin.
  if (value !== url.origin) {
    return { origin: null, error: `must be an exact origin like ${url.origin}` };
  }
  return { origin: url.origin, error: null };
}

/** Build the exact-match allow-list from the environment. */
export function buildAllowedOrigins(env = process.env, logger = console) {
  const origins = [...BASE_ALLOWED_ORIGINS, env.FRONTEND_URL];

  const preview = parsePreviewOrigin(env.CORS_PREVIEW_ORIGIN);
  if (preview.error) {
    logger.warn(`[CORS] Ignoring CORS_PREVIEW_ORIGIN: ${preview.error}`);
  } else if (preview.origin) {
    origins.push(preview.origin);
    logger.info(`[CORS] Preview origin allowed: ${preview.origin}`);
  }

  return origins.filter(Boolean);
}

/** Options for the `cors` middleware (same settings as before, list from buildAllowedOrigins). */
export function createCorsOptions(env = process.env, logger = console) {
  const allowedOrigins = buildAllowedOrigins(env, logger);
  return {
    origin: (origin, cb) => {
      // Allow requests with no origin (Postman, server-to-server)
      if (!origin) return cb(null, true);

      if (allowedOrigins.includes(origin)) {
        return cb(null, true);
      }

      logger.warn(`[CORS] Blocked origin: ${origin}`);
      // Block unknown origins cleanly (so behavior is predictable)
      return cb(null, false);
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Cache-Control"],
    optionsSuccessStatus: 204,
    credentials: false, // IMPORTANT for Bearer-token auth
    maxAge: 86400,
  };
}
