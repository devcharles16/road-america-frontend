// Backend security monitor: runs the shared read-only exposure check once
// shortly after startup and then every hour, and emails the owners privately
// through the existing Resend setup. The GitHub "Scheduled checks" workflow
// remains an independent backup.
//
// Privacy: logs contain only a generic PASS/FAIL line; table-level details go
// only into the private email.
//
// Duplicate prevention: an alert is sent when the state changes (pass -> fail,
// or the failure details change), a reminder at most once every 24 hours while
// it keeps failing, and one "resolved" email when it passes again. State is
// kept in memory, so a restart during an ongoing problem sends one new alert.
//
// Env (Render):
//   SUPABASE_URL                  existing
//   SUPABASE_ANON_KEY             the PUBLIC anon key (never the service-role key;
//                                 the monitor refuses any other key)
//   SECURITY_ALERT_TO             owner email address(es), comma-separated
//   SECURITY_MONITOR_DISABLED     "true" to switch the monitor off
// Email is sent with the existing RESEND_API_KEY / RESEND_FROM_EMAIL.
import { runExposureCheck } from "./exposureCheck.js";
import { sendEmail as defaultSendEmail } from "../utils/email.js";

export const HOUR_MS = 60 * 60 * 1000;
export const STARTUP_DELAY_MS = 60 * 1000;
export const REMINDER_MS = 24 * HOUR_MS;

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

export function createSecurityMonitor({
  env = process.env,
  fetchImpl = fetch,
  sendEmail = defaultSendEmail,
  now = () => Date.now(),
  log = (msg) => console.log(msg),
} = {}) {
  const state = { lastOk: null, lastSignature: null, lastAlertAt: 0, running: false };
  const recipients = () => String(env.SECURITY_ALERT_TO || "").split(",").map((s) => s.trim()).filter(Boolean);

  async function notify(kind, lines) {
    const to = recipients();
    if (!to.length) {
      log("[security-monitor] private notification not configured (SECURITY_ALERT_TO)");
      return false;
    }
    const subject =
      kind === "resolved"
        ? "[Road America] Security check passing again"
        : kind === "reminder"
          ? "[Road America] Security check STILL FAILING: action needed"
          : "[Road America] Security check FAILED: action needed";
    const html = `<p>${esc(subject)}</p><pre>${esc(lines.join("\n"))}</pre>
<p>Source: backend hourly monitor. This email is private; do not forward it to public channels.</p>`;
    const r = await sendEmail({ to, subject, html });
    const ok = r?.success !== false;
    log(`[security-monitor] private notification: ${ok ? "sent" : "FAILED"}`);
    return ok;
  }

  async function runOnce() {
    if (state.running) return null;
    state.running = true;
    try {
      const result = await runExposureCheck({ url: env.SUPABASE_URL, key: env.SUPABASE_ANON_KEY, fetchImpl });
      const t = now();
      log(`[security-monitor] check: ${result.ok ? "PASS" : result.configMissing ? "CONFIG MISSING" : "FAIL (details sent privately)"}`);
      // Signature of the failing details (ignores the summary line).
      const signature = result.ok ? null : result.lines.slice(1).filter((l) => !/: OK /.test(l)).join("\n") || result.lines.join("\n");

      let sent = null;
      if (!result.ok) {
        const changed = state.lastOk !== false || signature !== state.lastSignature;
        if (changed) sent = (await notify("alert", result.lines)) ? "alert" : "alert-failed";
        else if (t - state.lastAlertAt >= REMINDER_MS) sent = (await notify("reminder", result.lines)) ? "reminder" : "reminder-failed";
        if (sent === "alert" || sent === "reminder") state.lastAlertAt = t;
        // If delivery failed, keep the previous state so the next run retries.
        if (sent !== "alert-failed") {
          state.lastOk = false;
          state.lastSignature = signature;
        }
      } else {
        if (state.lastOk === false) sent = (await notify("resolved", result.lines)) ? "resolved" : "resolved-failed";
        if (sent !== "resolved-failed") {
          state.lastOk = true;
          state.lastSignature = null;
        }
      }
      return { ok: result.ok, sent };
    } catch (err) {
      log(`[security-monitor] check error: ${err?.message || err}`);
      return { ok: false, sent: null, error: true };
    } finally {
      state.running = false;
    }
  }

  function start({ setTimeoutImpl = setTimeout, setIntervalImpl = setInterval } = {}) {
    if (String(env.SECURITY_MONITOR_DISABLED || "").toLowerCase() === "true") {
      log("[security-monitor] disabled");
      return null;
    }
    const first = setTimeoutImpl(() => void runOnce(), STARTUP_DELAY_MS);
    const every = setIntervalImpl(() => void runOnce(), HOUR_MS);
    first?.unref?.();
    every?.unref?.();
    log("[security-monitor] started (startup check in 1 minute, then hourly)");
    return { first, every };
  }

  return { runOnce, start, state };
}
