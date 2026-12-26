// Internal payment-authorization alerts (RA-01 Phase 2D).
//
// Emails staff (ADMIN_ALERT_EMAIL) and, for escalations, the owner (SECURITY_ALERT_TO) about
// authorization issues that need a person, through the existing email helper. It runs at the end
// of each authorization reconciliation run (payments/authorizationReconciler.js, onRunComplete)
// and on untracked holds reported by the webhook (payments/untrackedHoldReports.js).
//
// It only reads: Supabase, Stripe (read-only client) and HubSpot. It never writes business data,
// never contacts customers and never captures, releases or renews anything. It never tells staff
// to capture: deadline alerts ask staff to verify the authorization and the Confirmed Carrier
// Assignment through the existing procedure.
//
// AUTHORIZATION_ALERTS: off (default; also for any invalid value) | on. Alerts can run while
// reconciliation is in observe mode (reconciliation itself stays read-only there) or active mode;
// with reconciliation off, no run happens and no alert is produced. Alerts are produced only by a
// server running against LIVE Stripe, from live-mode records only.
//
// Issues and when staff hear about them (urgent alerts go out any day of the week):
//   deadline        authorized hold within 48h of its capture deadline: staff notice;
//                   24h: urgent; 12h: owner escalation
//   renewal         an expired authorization (not a Checkout Session expiry, not a shipment
//                   cancellation) left a booking without a hold and nothing captured: staff notice
//   amount_mismatch, untracked_hold, uncertain (capture/cancellation), payment_review: immediate
//   reconciliation_failure: immediate once it has persisted for two consecutive runs
//   hubspot_ticket  missing, duplicate or ambiguous ticket: daily digest
//   Any issue unresolved for 48 hours is escalated to the owner.
//   Routine digest of everything open: the first run at or after 9:00 a.m. Eastern, Monday-Friday.
//
// Each issue is alerted on its own: one email per issue and urgency level per audience, with an
// idempotency key derived from the issue and level only, so a restart or an overlapping instance
// never repeats an alert Resend has already accepted within its 24-hour idempotency window (see
// "limitations" below). An issue is closed ONLY on positive evidence about that issue (its own
// record read back and seen resolved, its booking checked this run with no problem, or Stripe
// confirming the hold ended); absent, hidden, incomplete or unverifiable results keep it open.
// Staff and owner deliveries are tracked separately; a failed delivery is retried next run.
// Every external call is time-limited, so a hanging email or API request cannot stall alerts or
// the reconciliation that triggered them.
//
// Limitations: alert state lives in memory (like the security monitor). After a restart, an issue
// still open is re-alerted only if Resend no longer remembers its idempotency key (older than 24
// hours), and its 48-hour escalation clock starts again.
import crypto from 'node:crypto';
import supabase from '../supabaseClient.js';
import { getStripeClient, getStripeEnvironment } from '../utils/stripeClient.js';
import { getCardHoldStatusesForQuoteNumbers, normalizeQuoteNumberForSearch } from '../utils/hubspotTickets.js';
import { getCurrentTrackingStatus, CONFIRMED_ASSIGNMENT_STATUSES } from '../utils/bookingTerms.js';
import { sendEmail as defaultSendEmail } from '../utils/email.js';
import { readOnlyStripe, checkoutSessionIdentityProblem, paymentIntentIdentityProblem, selectAll, parseReconciliationMode } from './authorizationReconciler.js';
import { setUntrackedHoldListener } from './untrackedHoldReports.js';

const PREFIX = '[authorization-alerts]';
export const HOUR_MS = 60 * 60 * 1000;
export const DEADLINE_NOTICE_MS = 48 * HOUR_MS;
export const DEADLINE_URGENT_MS = 24 * HOUR_MS;
export const DEADLINE_OWNER_MS = 12 * HOUR_MS;
export const ESCALATE_AFTER_MS = 48 * HOUR_MS;
export const RENEWAL_WINDOW_MS = 30 * 24 * HOUR_MS;
export const UNTRACKED_LOOKBACK_MS = 8 * 24 * HOUR_MS;
export const DIGEST_HOUR_EASTERN = 9;
// Upper bound for any single alert step or email (API reads, Supabase reads, Resend).
export const ALERT_CALL_TIMEOUT_MS = 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * HOUR_MS;

// Levels: 1 staff notice, 2 urgent staff alert, 3 owner escalation.
const CATEGORIES = Object.freeze({
  deadline: { label: 'Authorization nearing its capture deadline', when: 'immediate' },
  renewal: { label: 'Expired authorization: renewal review needed', when: 'immediate' },
  amount_mismatch: { label: 'Amount mismatch', when: 'immediate' },
  untracked_hold: { label: 'Untracked Stripe hold', when: 'immediate' },
  uncertain: { label: 'Capture or cancellation uncertainty', when: 'immediate' },
  payment_review: { label: 'Payment record needs review', when: 'immediate' },
  reconciliation_failure: { label: 'Reconciliation failure', when: 'persistent' },
  hubspot_ticket: { label: 'Missing, duplicate or ambiguous HubSpot ticket', when: 'digest' },
});
// Payment rows whose state means a hold may be live or in flight (an untracked hold is one that
// no row tracks in any of these).
const TRACKING_STATUSES = ['authorized', 'capturing', 'captured', 'capture_uncertain', 'amount_mismatch', 'canceling', 'cancel_uncertain'];
const UNCERTAIN_STATUSES = ['capturing', 'canceling', 'capture_uncertain', 'cancel_uncertain'];
// A later row in one of these means the booking is not left without a hold.
const LATER_ATTEMPT_STATUSES = ['pending', ...TRACKING_STATUSES];
// A deadline issue's row in one of these is positively no longer an open authorization.
const ENDED_OR_MOVED_STATUSES = ['captured', 'capturing', 'capture_uncertain', 'capture_failed', 'expired', 'canceled', 'canceling', 'cancel_uncertain', 'duplicate_canceled', 'failed', 'amount_mismatch'];
const ROW_COLUMNS = 'id, reference_id, status, status_reason, livemode, stripe_payment_intent_id, stripe_checkout_session_id, authorized_at, capture_before, expires_at_estimate, canceled_at, created_at, updated_at';

/** off | on. Missing or invalid -> 'off'. */
export function parseAlertsSetting(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value === '') return { setting: 'off', invalid: false };
  return value === 'on' || value === 'off' ? { setting: value, invalid: false } : { setting: 'off', invalid: true };
}

/**
 * True when this row is a payment AUTHORIZATION that expired (Stripe let the hold lapse), including
 * historical rows recorded as 'canceled' with Stripe's expiry reason. Not a Checkout Session that
 * expired unpaid ('failed'), and not a release by staff or a shipment cancellation.
 */
export function isExpiredAuthorizationRow(row) {
  if (!row) return false;
  if (row.status === 'expired') return true;
  if (row.status !== 'canceled') return false;
  const reason = String(row.status_reason ?? '').trim();
  return reason === 'expired'
    || reason === 'automatic'
    || /^Verified in Stripe during cancellation: canceled \((expired|automatic)\)\.?$/.test(reason);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const recipients = (raw) => String(raw || '').split(',').map((s) => s.trim()).filter(Boolean);
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 32);
const piIdOf = (v) => (typeof v === 'string' ? v : v?.id || null);

/** Rejects if `promise` has not settled within `ms`; the late result is then ignored. */
function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms); timer.unref?.(); }),
  ]).finally(() => clearTimeout(timer));
}

function easternParts(ms) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday: parts.weekday, hour: Number(parts.hour) };
}
export function formatEastern(ms) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(new Date(ms));
}
/** True on Monday-Friday at or after 9:00 a.m. Eastern. */
export function isDigestTime(ms) {
  const { weekday, hour } = easternParts(ms);
  return !['Sat', 'Sun'].includes(weekday) && hour >= DIGEST_HOUR_EASTERN;
}

/**
 * What to tell staff about a hold nearing (or past) its capture deadline. Never recommends
 * capture: at most, staff are asked to verify the authorization and the Confirmed Carrier
 * Assignment through the existing capture procedure.
 */
export function deadlineAction({ passed, estimated, assignment }) {
  if (passed) return 'The deadline has passed. Do not capture. Verify the authorization in the Stripe Dashboard and review the booking\'s renewal requirements.';
  if (estimated) return 'This deadline is an estimate, so the authorization\'s validity is uncertain. Do not capture on this basis. Verify the authorization in the Stripe Dashboard and review the booking\'s renewal requirements.';
  if (assignment === undefined) return 'The carrier assignment could not be checked. Do not capture. Verify the authorization in the Stripe Dashboard and confirm the carrier assignment through the existing procedure.';
  if (CONFIRMED_ASSIGNMENT_STATUSES.includes(assignment)) {
    return `Website Tracking Status shows "${assignment}". Before the deadline, verify in the Stripe Dashboard that the authorization is still valid and confirm the Confirmed Carrier Assignment through the existing capture procedure.`;
  }
  return 'No confirmed carrier assignment is on file. Do not capture. Review the booking\'s renewal requirements before the deadline.';
}

/** Category of a reconciliation review item, from its key (see authorizationReconciler.js). */
function categoryOfReviewKey(key) {
  if (key === 'hubspot:unavailable') return 'reconciliation_failure';
  const hub = /^hubspot:(.+):(none|many|ambiguous|error)$/.exec(key);
  if (hub) return hub[2] === 'error' ? 'reconciliation_failure' : 'hubspot_ticket';
  const row = /^row:(\d+):(.+)$/.exec(key);
  if (!row) return 'payment_review';
  const kind = row[2];
  if (kind === 'mismatch') return 'amount_mismatch';
  if (['stuck', 'uncertain', 'succeeded'].includes(kind)) return 'uncertain';
  if (['verify', 'error'].includes(kind)) return 'reconciliation_failure';
  return 'payment_review';
}
const ACTION_BY_CATEGORY = {
  amount_mismatch: 'Do not request another payment. Compare the authorized amount with the current price, then release the hold through the cancellation procedure or arrange the correct authorization.',
  uncertain: 'Check this payment in the Stripe Dashboard and confirm whether the capture or release completed, then correct the booking through the normal procedure.',
  payment_review: 'Compare this booking\'s payment records with the Stripe Dashboard and resolve the difference through the normal procedure.',
  reconciliation_failure: 'Reconciliation could not complete this check. If it continues, check Stripe and HubSpot availability and the backend logs.',
  hubspot_ticket: 'Fix the HubSpot ticket so that exactly one ticket has this Quote Number.',
};

export function createAuthorizationAlerts({ env = process.env, now = () => Date.now(), log = console, sendEmail = defaultSendEmail, callTimeoutMs = ALERT_CALL_TIMEOUT_MS } = {}) {
  // key -> { issue, firstSeenAt, occurrences, staffLevel, ownerNotified }
  const open = new Map();
  const state = { lastDigestDate: null, resolvedSinceDigest: [], queue: Promise.resolve(), notLiveLogged: false };

  /** On only when AUTHORIZATION_ALERTS=on AND reconciliation runs (observe or active). */
  function enabled() {
    const { setting, invalid } = parseAlertsSetting(env.AUTHORIZATION_ALERTS);
    if (invalid) log.error(`${PREFIX} AUTHORIZATION_ALERTS has an unsupported value; treated as "off".`);
    return setting === 'on' && parseReconciliationMode(env.AUTHORIZATION_RECONCILIATION_MODE).mode !== 'off';
  }
  /** Production staff alerts require a server confirmed to be running against live Stripe. */
  function confirmedLive(expectedLive) {
    if (expectedLive === true) return true;
    if (!state.notLiveLogged) log.log(`${PREFIX} not running against live Stripe; no staff alerts are produced.`);
    state.notLiveLogged = true;
    return false;
  }
  const serialize = (fn) => (state.queue = state.queue.then(fn, fn).catch((err) => log.error(`${PREFIX} ${err?.message || err}`)));
  const timed = (promise, label) => withTimeout(promise, callTimeoutMs, label);

  // ---------------- detectors (read-only) ----------------
  // Each returns { found: Issue[], resolved: key[] }, where `resolved` lists ONLY open issues whose
  // resolution this check positively established. Anything else stays as it was.

  async function readRowsById(ids) {
    if (!ids.length) return new Map();
    const rows = await selectAll(() => supabase.from('payment_authorizations').select(ROW_COLUMNS).in('id', ids));
    return new Map(rows.map((r) => [r.id, r]));
  }

  async function detectDeadlines(nowMs) {
    const rows = await selectAll(() => supabase.from('payment_authorizations').select(ROW_COLUMNS).eq('status', 'authorized').eq('livemode', true));
    const found = [];
    for (const row of rows) {
      if (row.livemode !== true) continue;
      const estimated = !row.capture_before;
      const deadlineMs = Date.parse(row.capture_before || row.expires_at_estimate || '') || (Date.parse(row.authorized_at || '') + SEVEN_DAYS_MS);
      if (!Number.isFinite(deadlineMs)) continue;
      const left = deadlineMs - nowMs;
      if (left > DEADLINE_NOTICE_MS) continue;
      const level = left <= DEADLINE_OWNER_MS ? 3 : left <= DEADLINE_URGENT_MS ? 2 : 1;
      let assignment = null;
      try { assignment = await getCurrentTrackingStatus(row.reference_id); } catch { assignment = undefined; }
      const when = `${formatEastern(deadlineMs)}${estimated ? ' (estimated)' : ''}`;
      found.push({
        key: `deadline:${row.id}`, category: 'deadline', level, ref: row.reference_id, rowId: row.id, stripe: row.stripe_payment_intent_id,
        what: left > 0 ? `The card authorization expires ${when}.` : `The card authorization's deadline (${when}) has passed but it is still recorded as authorized.`,
        action: deadlineAction({ passed: left <= 0, estimated, assignment }),
      });
    }
    // Open deadline issues not found again: closed only if their own row is read back and is no
    // longer an open authorization. A missing or still-authorized row keeps the issue open.
    const foundKeys = new Set(found.map((i) => i.key));
    const prior = [...open.values()].filter((r) => r.issue.category === 'deadline' && !foundKeys.has(r.issue.key));
    const byId = await readRowsById(prior.map((r) => r.issue.rowId));
    const resolved = prior.filter((r) => ENDED_OR_MOVED_STATUSES.includes(byId.get(r.issue.rowId)?.status)).map((r) => r.issue.key);
    return { found, resolved };
  }

  /** Whether one booking (its complete rows and cancellation record) needs a renewal review. */
  function renewalState(list, canceled) {
    if (!list.length || list.some((r) => r.livemode !== true)) return {}; // test mode never alerts
    if (canceled) return {}; // a shipment cancellation, not a renewal
    if (list.some((r) => r.status === 'captured')) return {};
    const meaningful = list.filter((r) => r.status !== 'failed'); // failed = a Checkout Session that never held money
    const latest = meaningful[meaningful.length - 1];
    if (!latest || !isExpiredAuthorizationRow(latest)) return {};
    if (list.some((r) => r.id > latest.id && LATER_ATTEMPT_STATUSES.includes(r.status))) return {};
    return { needsRenewal: latest };
  }

  async function detectRenewals(nowMs) {
    const since = new Date(nowMs - RENEWAL_WINDOW_MS).toISOString();
    const recent = await selectAll(() => supabase.from('payment_authorizations').select('id, reference_id').gte('updated_at', since).eq('livemode', true));
    // Bookings with an open renewal issue are always re-examined, so an issue is never closed just
    // because its booking left the 30-day discovery window.
    const openRenewals = [...open.values()].filter((r) => r.issue.category === 'renewal');
    const refs = [...new Set([...recent.map((r) => r.reference_id), ...openRenewals.map((r) => r.issue.ref)])];
    const found = [];
    const evidence = new Map(); // ref -> { list, canceled } read in full this run
    for (let i = 0; i < refs.length; i += 100) {
      const chunk = refs.slice(i, i + 100);
      const rows = await selectAll(() => supabase.from('payment_authorizations').select(ROW_COLUMNS).in('reference_id', chunk));
      // booking_cancellations has no id column: reference_id is its primary key (booking_cancellations_setup.sql).
      const canceled = new Set((await selectAll(() => supabase.from('booking_cancellations').select('reference_id').in('reference_id', chunk), { orderBy: 'reference_id' })).map((c) => c.reference_id));
      for (const ref of chunk) {
        const list = rows.filter((r) => r.reference_id === ref).sort((a, b) => a.id - b.id);
        evidence.set(ref, { list, canceled: canceled.has(ref) });
        const s = renewalState(list, canceled.has(ref));
        if (!s.needsRenewal) continue;
        const latest = s.needsRenewal;
        const endedMs = Date.parse(latest.canceled_at || latest.updated_at || '');
        const key = `renewal:${ref}:${latest.id}`;
        if (Number.isFinite(endedMs) && nowMs - endedMs > RENEWAL_WINDOW_MS && !open.has(key)) continue; // only new issues are windowed
        found.push({
          key, category: 'renewal', level: 1, ref, rowId: latest.id, stripe: latest.stripe_payment_intent_id,
          what: `The card authorization expired${Number.isFinite(endedMs) ? ` (${formatEastern(endedMs)})` : ''}; the booking has no active hold and nothing was captured.`,
          action: 'Review the booking\'s renewal requirements: a new authorization is needed before carrier assignment. Do not capture. (The system does not renew or contact the customer.)',
        });
      }
    }
    const foundKeys = new Set(found.map((i) => i.key));
    // Closed only on concrete evidence for that booking, read in full this run: a shipment
    // cancellation, a capture, or a later authorization attempt after the expired one (even if that
    // one later expired too, which then raises its own issue). Missing rows or other-mode rows are
    // not evidence and keep the issue open.
    const resolved = openRenewals.filter((r) => {
      if (foundKeys.has(r.issue.key)) return false;
      const e = evidence.get(r.issue.ref);
      if (!e || !e.list.length || e.list.some((x) => x.livemode !== true)) return false;
      return e.canceled
        || e.list.some((x) => x.status === 'captured')
        || e.list.some((x) => x.id > r.issue.rowId && x.status !== 'failed');
    }).map((r) => r.issue.key);
    return { found, resolved };
  }

  async function trackedBy(paymentIntentId) {
    const rows = await selectAll(() => supabase.from('payment_authorizations').select('id, status, livemode').eq('stripe_payment_intent_id', paymentIntentId));
    return rows.some((r) => TRACKING_STATUSES.includes(r.status));
  }

  /** Verified PaymentIntent of an untracked-hold issue, or null when it cannot be verified. */
  async function verifiedUntrackedPi(stripe, issue) {
    const piId = issue.stripe;
    if (!piId || !issue.ref) return null;
    const pi = await stripe.paymentIntents.retrieve(piId);
    // Same identity rule as reconciliation: expected id, live mode, this booking's reference.
    if (paymentIntentIdentityProblem(pi, piId, { reference_id: issue.ref }, true)) return null;
    return pi;
  }

  async function detectUntracked(nowMs, stripe) {
    const found = [];
    const resolved = [];
    // (a) attempts recorded as failed whose Checkout Session nevertheless completed with a live hold
    const since = new Date(nowMs - UNTRACKED_LOOKBACK_MS).toISOString();
    const failed = await selectAll(() => supabase.from('payment_authorizations').select(ROW_COLUMNS).eq('status', 'failed').eq('livemode', true).gte('created_at', since));
    for (const row of failed) {
      if (!row.stripe_checkout_session_id || row.livemode !== true) continue;
      try {
        const session = await stripe.checkout.sessions.retrieve(row.stripe_checkout_session_id);
        if (checkoutSessionIdentityProblem(session, row, true) || session.status !== 'complete') continue;
        const piId = piIdOf(session.payment_intent);
        if (!piId) continue;
        const pi = await stripe.paymentIntents.retrieve(piId);
        if (paymentIntentIdentityProblem(pi, piId, row, true)) continue;
        if (pi.status === 'requires_capture' && !(await trackedBy(piId))) found.push(untrackedIssue({ sessionId: session.id, referenceId: row.reference_id, paymentIntentId: piId }));
      } catch { /* unknown */ }
    }
    // (b) every open untracked-hold issue: closed only when its verified PaymentIntent is canceled
    // (the hold ended) or a payment row now tracks it. Any other status, an unverifiable identity
    // or an error keeps it open.
    for (const [key, rec] of open) {
      if (rec.issue.category !== 'untracked_hold' || found.some((i) => i.key === key)) continue;
      try {
        const pi = await verifiedUntrackedPi(stripe, rec.issue);
        if (!pi) continue;
        if (await trackedBy(pi.id)) resolved.push(key);
        else if (pi.status === 'canceled') resolved.push(key);
        else if (pi.status === 'requires_capture') found.push(rec.issue);
      } catch { /* unknown */ }
    }
    return { found, resolved };
  }

  function untrackedIssue({ sessionId, referenceId, paymentIntentId }) {
    return {
      key: `untracked:${sessionId}`, category: 'untracked_hold', level: 2, ref: referenceId || null, stripe: paymentIntentId || null, session: sessionId,
      what: 'Stripe holds an authorization for this booking that no payment record tracks.',
      action: 'Check this PaymentIntent in the Stripe Dashboard and decide, through the normal procedure, whether it should be recorded or released. The system has not released or captured it.',
    };
  }

  /** Issues from the reconciliation run, and which earlier ones it positively confirmed resolved. */
  async function fromReconciliation(summary) {
    const found = [];
    const rowsWithIssue = new Set();
    for (const { key, message } of summary.issues || []) {
      const category = categoryOfReviewKey(key);
      const rowMatch = /^row:(\d+):/.exec(key);
      const rowId = rowMatch ? Number(rowMatch[1]) : null;
      if (rowId != null) rowsWithIssue.add(rowId);
      const hub = /^hubspot:(.+):(none|many|ambiguous|error)$/.exec(key);
      const ref = rowId != null ? summary.rowRefs?.get(rowId) ?? null : hub ? hub[1] : null;
      found.push({ key, category, level: category === 'uncertain' ? 2 : 1, ref, rowId, what: message, action: ACTION_BY_CATEGORY[category] || ACTION_BY_CATEGORY.payment_review });
    }
    if (summary.runFailed) {
      found.push({ key: 'reconciliation:run', category: 'reconciliation_failure', level: 1, ref: null, what: 'The reconciliation run stopped on an error.', action: ACTION_BY_CATEGORY.reconciliation_failure });
    }
    const current = new Set(found.map((i) => i.key));

    const resolved = [];
    const priorRowIssues = [...open.values()].filter((r) => /^row:/.test(r.issue.key) && !current.has(r.issue.key));
    let rowsNow = null;
    try { rowsNow = await readRowsById([...new Set(priorRowIssues.map((r) => r.issue.rowId))]); } catch { rowsNow = null; }
    for (const rec of priorRowIssues) {
      const { key, rowId, category } = rec.issue;
      const status = rowsNow?.get(rowId)?.status;
      const leftState = status !== undefined && (
        (category === 'amount_mismatch' && status !== 'amount_mismatch')
        || (category === 'uncertain' && !UNCERTAIN_STATUSES.includes(status) && status !== 'authorized'));
      const checkedClean = summary.evaluatedRowIds?.has(rowId) && !rowsWithIssue.has(rowId);
      if (leftState || checkedClean) resolved.push(key);
    }
    for (const rec of open.values()) {
      const { key } = rec.issue;
      if (current.has(key)) continue;
      if (key === 'hubspot:unavailable' && summary.hubspotReadOk === true) resolved.push(key);
      if (key === 'reconciliation:run' && summary.runFailed === false) resolved.push(key);
      const hub = /^hubspot:(.+):(none|many|ambiguous|error)$/.exec(key);
      if (hub) {
        if (hub[2] === 'ambiguous') {
          if (summary.ambiguityComplete && !summary.ambiguousKeys.has(normalizeQuoteNumberForSearch(hub[1]))) resolved.push(key);
        } else if (summary.okTicketRefs?.has(hub[1])) {
          resolved.push(key);
        }
      }
    }
    return { found, resolved: [...new Set(resolved)] };
  }

  /** Missing or duplicate ticket issues still open: confirmed resolved when HubSpot now returns exactly one ticket. */
  async function recheckTickets() {
    const pending = [...open.values()].filter((r) => /^hubspot:.+:(none|many)$/.test(r.issue.key));
    if (!pending.length) return [];
    try {
      const byRef = await timed(getCardHoldStatusesForQuoteNumbers([...new Set(pending.map((r) => r.issue.ref))]), 'HubSpot ticket re-check');
      return pending.filter((r) => Array.isArray(byRef.get(r.issue.ref)) && byRef.get(r.issue.ref).length === 1).map((r) => r.issue.key);
    } catch {
      return [];
    }
  }

  // ---------------- state, escalation and sending ----------------
  function upsert(issue, nowMs) {
    const rec = open.get(issue.key);
    if (rec) {
      rec.issue = issue; // escalation by age is applied in desiredLevel()
      rec.occurrences++;
    } else {
      open.set(issue.key, { issue, firstSeenAt: nowMs, occurrences: 1, staffLevel: 0, ownerNotified: false });
    }
  }
  function resolve(key, nowMs) {
    const rec = open.get(key);
    if (!rec) return;
    open.delete(key);
    state.resolvedSinceDigest.push({ ...rec.issue, resolvedAt: nowMs });
  }
  function desiredLevel(rec, nowMs) {
    const aged = nowMs - rec.firstSeenAt >= ESCALATE_AFTER_MS ? 3 : 0;
    return Math.max(rec.issue.level, aged);
  }
  function wantsImmediate(rec) {
    const { when } = CATEGORIES[rec.issue.category] || {};
    return when === 'immediate' || (when === 'persistent' && rec.occurrences >= 2);
  }

  const tableHead = '<tr><th>Issue</th><th>Booking</th><th>What happened</th><th>What to do</th><th>Stripe</th></tr>';
  const issueRow = (issue, extra = '') => `<tr>
<td>${esc(CATEGORIES[issue.category]?.label || issue.category)}</td>
<td>${esc(issue.ref || '—')}</td>
<td>${esc(issue.what)}${extra}</td>
<td>${esc(issue.action)}</td>
<td>${esc([issue.stripe, issue.session].filter(Boolean).join(' / ') || '—')}</td>
</tr>`;
  const footer = '<p>Internal alert from the Road America backend. It contains no customer details; look the booking up by its reference. The system never captures, releases or renews payments on its own.</p>';
  const page = (title, intro, rows, extra = '') => `<p><strong>${esc(title)}</strong></p><p>${esc(intro)}</p>
<table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:13px">
${tableHead}
${rows}
</table>${extra}
${footer}`;

  async function deliver(to, subject, html, idempotencyKey) {
    if (!to.length) {
      log.error(`${PREFIX} no recipient configured for "${subject}"; not sent.`);
      return false;
    }
    // Delivered only when the email helper confirms success (utils/email.js returns
    // { success: true, data } from Resend, including Resend's replay of an earlier send with the
    // same idempotency key, which returns that email's id). Every error, including Resend's
    // concurrent_idempotent_requests (still processing), invalid_idempotency_key and
    // invalid_idempotent_request, and any unconfirmed result, is NOT delivered and is retried on
    // the next run.
    try {
      const r = await timed(sendEmail({ to, subject, html, idempotencyKey }), 'email');
      if (r?.success === true) {
        log.log(`${PREFIX} sent: ${subject}`);
        return true;
      }
      const e = r?.error || r?.err;
      const reason = e ? [e.name, e.message].filter(Boolean).join(': ') : 'not confirmed';
      log.error(`${PREFIX} NOT delivered (${reason}); will retry: ${subject}`);
      return false;
    } catch (err) {
      log.error(`${PREFIX} NOT delivered (${[err?.name, err?.message].filter(Boolean).join(': ') || err}); will retry: ${subject}`);
      return false;
    }
  }

  /**
   * One email per issue and level, to staff when its urgency rose since staff were last told, and
   * to the owner once when it reaches escalation. The two are tracked separately. Each email's
   * content and idempotency key depend only on the issue and level, so a restart or another
   * instance re-sending it is refused by Resend within its 24-hour window.
   */
  async function sendImmediate(nowMs) {
    for (const rec of [...open.values()]) {
      const level = desiredLevel(rec, nowMs);
      const { issue } = rec;
      const label = CATEGORIES[issue.category]?.label || issue.category;
      if ((wantsImmediate(rec) || level >= 3) && level > rec.staffLevel) {
        const urgent = level >= 2;
        const subject = `[Road America] ${urgent ? 'URGENT: ' : ''}${label}: ${issue.ref || 'payments'}`;
        const html = page(subject, level >= 3 ? 'This item is escalated.' : 'Needs attention:', issueRow(issue));
        if (await deliver(recipients(env.ADMIN_ALERT_EMAIL), subject, html, `ra-auth-alert:staff:${hash(`${issue.key}|${level}`)}`)) rec.staffLevel = level;
      }
      if (level >= 3 && !rec.ownerNotified) {
        const subject = `[Road America] ESCALATION: ${label}: ${issue.ref || 'payments'}`;
        const reason = issue.category === 'deadline' && issue.level >= 3 ? 'Within 12 hours of a capture deadline (or past it).' : 'Unresolved for more than 48 hours.';
        const html = page(subject, reason, issueRow(issue));
        if (await deliver(recipients(env.SECURITY_ALERT_TO), subject, html, `ra-auth-alert:owner:${hash(issue.key)}`)) rec.ownerNotified = true;
      }
    }
  }

  async function sendDigest(nowMs, summary) {
    if (!isDigestTime(nowMs)) return;
    const { date } = easternParts(nowMs);
    if (state.lastDigestDate === date) return;
    const recs = [...open.values()].sort((a, b) => a.issue.category.localeCompare(b.issue.category) || String(a.issue.ref).localeCompare(String(b.issue.ref)));
    const resolved = state.resolvedSinceDigest;
    if (!recs.length && !resolved.length) { state.lastDigestDate = date; return; }
    const subject = `[Road America] Payment authorization digest (${date}): ${recs.length} open`;
    const rows = recs.map((r) => issueRow(r.issue, ` <em>(open since ${esc(formatEastern(r.firstSeenAt))}${nowMs - r.firstSeenAt >= ESCALATE_AFTER_MS ? ', over 48 hours' : ''})</em>`)).join('\n');
    const resolvedHtml = resolved.length
      ? `<p>Resolved since the last digest:</p><ul>${resolved.map((i) => `<li>${esc(CATEGORIES[i.category]?.label || i.category)}: ${esc(i.ref || '—')}</li>`).join('')}</ul>`
      : '';
    const observeHtml = summary?.mode === 'observe' && summary.wouldCorrect
      ? `<p>Reconciliation is in observe mode: ${summary.wouldCorrect} correction(s) would be applied automatically once it is active (not listed above).</p>`
      : '';
    const ok = await deliver(recipients(env.ADMIN_ALERT_EMAIL), subject, page(subject, 'Everything currently open:', rows, resolvedHtml + observeHtml), `ra-auth-digest:${date}`);
    if (ok) { state.lastDigestDate = date; state.resolvedSinceDigest = []; }
  }

  /** onRunComplete for the reconciler. Never throws; every step is time-limited. */
  async function processRun(summary) {
    if (!enabled() || !summary || summary.skipped) return;
    if (!confirmedLive(summary.expectedLive)) return;
    return serialize(async () => {
      const nowMs = now();
      let stripe = null;
      try { stripe = readOnlyStripe(getStripeClient()); } catch { stripe = null; }

      const steps = [
        ['reconciliation', () => fromReconciliation(summary)],
        ['deadlines', () => detectDeadlines(nowMs)],
        ['renewals', () => detectRenewals(nowMs)],
        ...(stripe ? [['untracked', () => detectUntracked(nowMs, stripe)]] : []),
      ];
      for (const [name, step] of steps) {
        let result;
        try {
          result = await timed(step(), `${name} check`);
        } catch (err) {
          log.error(`${PREFIX} ${name} check failed (${err?.message || err}); its issues are left as they were.`);
          continue;
        }
        for (const issue of result.found) upsert(issue, nowMs);
        for (const key of result.resolved) resolve(key, nowMs);
      }
      for (const key of await recheckTickets()) resolve(key, nowMs);

      await sendImmediate(nowMs);
      await sendDigest(nowMs, summary);
    });
  }

  /** Listener for untracked holds reported by the webhook. Never throws. */
  async function onUntrackedHold(report) {
    if (!enabled()) return;
    let live = false;
    try { live = getStripeEnvironment() === 'live'; } catch { live = false; }
    if (!confirmedLive(live)) return;
    return serialize(async () => {
      const nowMs = now();
      upsert(untrackedIssue(report), nowMs);
      await sendImmediate(nowMs);
    });
  }

  function register() {
    setUntrackedHoldListener(onUntrackedHold);
  }

  /** Resolves once queued alert work has finished (for orderly shutdown and tests). */
  const idle = () => state.queue;

  return { processRun, onUntrackedHold, register, idle, open, state };
}
