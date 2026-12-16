// Read-only exposure monitor. Uses only the PUBLIC Supabase key (the same one
// every website visitor has) and HEAD requests with a row count, so no row data
// is ever returned. Never use a service-role key here.
//
// Confidentiality: the repository and its Actions logs are public, so this
// script prints only a generic PASS/FAIL line. Details (which table, what was
// found) are written to REPORT_FILE, which the workflow emails privately to
// the owners and never prints or uploads.
//
// Detection works even when a table has zero rows:
//  - LOCKED tables have had all table privileges revoked from the public and
//    signed-in roles, so the expected answer is "permission denied" (401/403).
//    ANY successful answer, even with 0 rows, means a privilege was granted:
//    that is reported as an exposure.
//  - ROW_PROTECTED tables would rely on row-level security only (0 visible
//    rows expected). Since the Stage B migration (2026-12-16) every
//    operational table is LOCKED, so this list is empty; it is kept for any
//    future table that deliberately keeps browser privileges.
//
// Env: SUPABASE_URL, SUPABASE_ANON_KEY (public values), REPORT_FILE (optional).
import fs from "node:fs";
import { pathToFileURL } from "node:url";

export const LOCKED = [
  "quotes", "shipments", "profiles", "payment_authorizations", "booking_selections",
  "booking_details", "booking_cancellations", "booking_audit_log",
  "customer_notification_preferences", "business_inquiries",
];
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
  if (status === 404) return level === "locked" ? "unverified" : "ok"; // table missing
  return "unverified";
}

// Backward-compatible helper used by older tests.
export function isExposed(status, contentRange) {
  const c = classify("row-protected", status, contentRange);
  return c === "ok" ? false : c === "exposed" ? true : null;
}

async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  const reportFile = process.env.REPORT_FILE;
  const lines = [];
  const write = () => reportFile && fs.writeFileSync(reportFile, lines.join("\n") + "\n", { mode: 0o600 });

  if (!url || !key) {
    lines.push("Monitor configuration missing (SUPABASE_URL / SUPABASE_ANON_KEY repository variables).");
    write();
    console.log("Scheduled check: CONFIG MISSING");
    process.exit(2);
  }

  let failures = 0;
  for (const table of TABLES) {
    const level = LOCKED.includes(table) ? "locked" : "row-protected";
    let result;
    try {
      const res = await fetch(`${url}/rest/v1/${table}?select=*`, {
        method: "HEAD",
        headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: "count=exact" },
      });
      result = { status: res.status, c: classify(level, res.status, res.headers.get("content-range")) };
    } catch (err) {
      result = { status: "network-error", c: "unverified", err: err.message };
    }
    if (result.c !== "ok") failures++;
    lines.push(`${table} [${level}]: ${result.c.toUpperCase()} (HTTP ${result.status}${result.err ? ", " + result.err : ""})`);
  }
  lines.unshift(failures ? `FAIL: ${failures} problem(s) found.` : "PASS: no server-only table is reachable with the public key.");
  write();
  console.log(`Scheduled check: ${failures ? "FAIL (details sent privately)" : "PASS"}`);
  process.exit(failures ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
