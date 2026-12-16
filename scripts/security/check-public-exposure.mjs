// Read-only exposure monitor. Uses only the PUBLIC Supabase key (the same one
// every website visitor has) and asks, for each server-only table, how many
// rows it can see. Requests are HEAD with a count, so no row data is ever
// returned. Exits 1 (and the scheduled workflow fails and alerts) if any
// server-only table is visible to the public key.
//
// Env: SUPABASE_URL, SUPABASE_ANON_KEY (public values).
// Run: npm run security:exposure-check

const SERVER_ONLY_TABLES = [
  'quotes', 'shipments', 'profiles', 'payment_authorizations', 'booking_selections',
  'booking_details', 'booking_cancellations', 'booking_audit_log',
  'customer_notification_preferences', 'business_inquiries',
];

// Pure decision, exported for tests: is this response an exposure?
export function isExposed(status, contentRange) {
  if (status === 401 || status === 403 || status === 404) return false; // denied or no such table
  if (status >= 200 && status < 300) {
    const total = String(contentRange ?? '').split('/')[1];
    if (total === '0') return false;
    if (/^\d+$/.test(total ?? '')) return true;
  }
  return null; // unexpected or no exact count: treated as a failure to verify
}

export const TABLES = SERVER_ONLY_TABLES;

async function main() {
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_ANON_KEY;
if (!url || !key) {
  console.error('SUPABASE_URL and SUPABASE_ANON_KEY must be set.');
  process.exit(2);
}
const problems = [];
for (const table of SERVER_ONLY_TABLES) {
  let res;
  try {
    res = await fetch(`${url}/rest/v1/${table}?select=*`, {
      method: 'HEAD',
      headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: 'count=exact' },
    });
  } catch (err) {
    problems.push(`${table}: could not check (${err.message})`);
    continue;
  }
  const exposed = isExposed(res.status, res.headers.get('content-range'));
  const label = exposed === false ? 'OK (not visible)' : exposed ? 'EXPOSED' : `UNVERIFIED (HTTP ${res.status})`;
  console.log(`${table.padEnd(36)} ${label}`);
  if (exposed !== false) problems.push(`${table}: ${label}`);
}

if (problems.length) {
  console.error(`\nPublic-key exposure check FAILED:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('\nNo server-only table is visible to the public key.');
}

import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
