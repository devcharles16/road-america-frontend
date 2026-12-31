// Shared, read-only public-key exposure check. Used by the backend's hourly
// security monitor (server/security/securityMonitor.js) and by the GitHub
// "Scheduled checks" workflow (scripts/security/check-public-exposure.mjs).
//
// Uses only the PUBLIC anon key and HEAD requests with a row count, so no row
// data is ever returned. Every operational table must answer "permission
// denied"; any successful answer (even 0 rows) means a privilege was granted.

export const LOCKED = [
  "quotes", "shipments", "profiles", "payment_authorizations", "booking_selections",
  "booking_details", "booking_cancellations", "booking_audit_log",
  "customer_notification_preferences", "business_inquiries",
  // Admin Vision & Projects (vision_projects_setup.sql). Ship only after that migration has run.
  "ra_projects", "ra_project_history", "ra_vision", "ra_vision_history",
  // Customer journey analytics (journey_events_setup.sql). Ship only after that migration has run.
  "journey_events",
];
// Tables that would rely on row-level security only (0 visible rows expected).
// Empty since the Stage B migration (2026-12-16); kept for future use.
export const ROW_PROTECTED = [];
export const TABLES = [...LOCKED, ...ROW_PROTECTED];

/**
 * Classify one response. Returns "ok" | "exposed" | "unverified".
 *  - locked: only permission denied is ok; any 2xx is an exposure.
 *  - row-protected: denied or exactly 0 visible rows is ok.
 */
export function classify(level, status, contentRange) {
  if (status === 401 || status === 403) return "ok";
  if (status >= 200 && status < 300) {
    if (level === "locked") return "exposed";
    const total = String(contentRange ?? "").split("/")[1];
    if (total === "0") return "ok";
    if (/^\d+$/.test(total ?? "")) return "exposed";
    return "unverified";
  }
  if (status === 404) return level === "locked" ? "unverified" : "ok";
  return "unverified";
}

/** The role inside a Supabase API key (JWT), or null if unreadable. */
export function keyRole(key) {
  try {
    const payload = String(key).split(".")[1];
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).role ?? null;
  } catch {
    return null;
  }
}

/**
 * Run the check. Returns { ok, failures, lines } where lines are the private
 * per-table details (never log these publicly).
 * Refuses to run with anything but the public anon key.
 */
export async function runExposureCheck({ url, key, fetchImpl = fetch }) {
  if (!url || !key) {
    return { ok: false, failures: 1, configMissing: true, lines: ["Monitor configuration missing (Supabase URL / anon key)."] };
  }
  if (keyRole(key) !== "anon") {
    return { ok: false, failures: 1, configMissing: true, lines: ["Refusing to run: the configured key is not the public anon key."] };
  }
  const lines = [];
  let failures = 0;
  for (const table of TABLES) {
    const level = LOCKED.includes(table) ? "locked" : "row-protected";
    let status;
    let c;
    let err;
    try {
      const res = await fetchImpl(`${url}/rest/v1/${table}?select=*`, {
        method: "HEAD",
        headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: "count=exact" },
      });
      status = res.status;
      c = classify(level, res.status, res.headers.get("content-range"));
    } catch (e) {
      status = "network-error";
      c = "unverified";
      err = e?.message;
    }
    if (c !== "ok") failures++;
    lines.push(`${table} [${level}]: ${c.toUpperCase()} (HTTP ${status}${err ? ", " + err : ""})`);
  }
  lines.unshift(failures ? `FAIL: ${failures} problem(s) found.` : "PASS: no server-only table is reachable with the public key.");
  return { ok: failures === 0, failures, lines };
}
