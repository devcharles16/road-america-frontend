// GitHub "Scheduled checks" entry point for the read-only exposure check.
// The check itself lives in server/security/exposureCheck.js and is shared
// with the backend's hourly security monitor.
//
// Confidentiality: the repository and its Actions logs are public, so this
// prints only a generic PASS/FAIL line. Details are written to REPORT_FILE,
// which the workflow emails privately to the owners and never prints.
//
// Env: SUPABASE_URL, SUPABASE_ANON_KEY (public values), REPORT_FILE (optional).
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { runExposureCheck } from "../../server/security/exposureCheck.js";

export { classify, LOCKED, ROW_PROTECTED, TABLES } from "../../server/security/exposureCheck.js";
import { classify as classifyFn } from "../../server/security/exposureCheck.js";

// Backward-compatible helper used by tests.
export function isExposed(status, contentRange) {
  const c = classifyFn("row-protected", status, contentRange);
  return c === "ok" ? false : c === "exposed" ? true : null;
}

async function main() {
  const reportFile = process.env.REPORT_FILE;
  const result = await runExposureCheck({ url: process.env.SUPABASE_URL, key: process.env.SUPABASE_ANON_KEY });
  if (reportFile) fs.writeFileSync(reportFile, result.lines.join("\n") + "\n", { mode: 0o600 });
  if (result.configMissing) {
    console.log("Scheduled check: CONFIG MISSING");
    process.exit(2);
  }
  console.log(`Scheduled check: ${result.ok ? "PASS" : "FAIL (details sent privately)"}`);
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
