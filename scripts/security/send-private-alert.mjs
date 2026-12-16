// Emails the monitor result privately to the business owners via Resend.
// Prints nothing about the content (the Actions log is public).
//
// Env (GitHub Actions secrets):
//   SECURITY_ALERT_RESEND_API_KEY  a dedicated, send-only Resend key
//   SECURITY_ALERT_TO              owner address(es), comma-separated
//   SECURITY_ALERT_FROM            verified sender, e.g. "Road America <alerts@roadamericatransport.com>"
// Args: <kind: alert|heartbeat|test> <reportFile> <runUrl>
import fs from "node:fs";

const [kind = "alert", reportFile, runUrl = ""] = process.argv.slice(2);
const key = process.env.SECURITY_ALERT_RESEND_API_KEY;
const to = String(process.env.SECURITY_ALERT_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
const from = process.env.SECURITY_ALERT_FROM;

if (!key || !to.length || !from) {
  console.log("Private notification: NOT CONFIGURED");
  process.exit(3);
}

const report = reportFile && fs.existsSync(reportFile) ? fs.readFileSync(reportFile, "utf8") : "(no report)";
const subjects = {
  alert: "[Road America] Security check FAILED: action needed",
  heartbeat: "[Road America] Weekly security check: running normally",
  test: "[Road America] Security check: test notification",
};
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const html = `<p>${esc(subjects[kind] || subjects.alert)}</p><pre>${esc(report)}</pre><p>Run: ${esc(runUrl)}</p>
<p>This email is private. Do not forward it to public channels.</p>`;

const res = await fetch("https://api.resend.com/emails", {
  method: "POST",
  headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
  body: JSON.stringify({ from, to, subject: subjects[kind] || subjects.alert, html }),
});
console.log(`Private notification: ${res.ok ? "SENT" : "FAILED"}`);
process.exit(res.ok ? 0 : 4);
