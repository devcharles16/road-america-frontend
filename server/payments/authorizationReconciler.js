// Authorization reconciliation (RA-01 Phase 2C).
//
// Hourly, inside the backend (the security monitor's pattern, as a separate module), this brings
// payment_authorizations and HubSpot's Customer Card Hold Status back in line with Stripe, which
// is authoritative, when a webhook or a HubSpot write was missed (e.g. a ticket deleted while its
// hold expired, then restored showing "Authorized").
//
// Pass A, Stripe -> Supabase (rows of this server's Stripe mode only, live or test):
//   pending          (older than 15 minutes) read the Checkout Session:
//                      open      -> untouched
//                      expired   -> the webhook's checkout.session.expired handling
//                      complete  -> the webhook's checkout.session.completed handling, in its
//                                   reconciliation form (records the authorization or a mismatch
//                                   after every normal check; never releases, cancels or writes
//                                   HubSpot)
//   authorized       read the PaymentIntent: canceled -> the webhook's payment_intent.canceled
//                    handling in its reconciliation form (expired/canceled; booking unlocked only
//                    if no other authorization is active; no HubSpot write)
//   amount_mismatch  read the PaymentIntent: canceled -> resolved as the webhook would
//   capturing/canceling stuck for over an hour, and *_uncertain: review only
// Pass B, Supabase -> HubSpot (Card Hold Status only; the ONLY place reconciliation writes it),
// for bookings with a live authorization or with payment rows changed in the last 30 days,
// corrected only when the state is conclusive:
//   "Authorized"      exactly one authorized row whose hold Stripe confirms live
//   "Not Authorized"  no attempt pending, uncertain, captured or mismatched, and Stripe confirms
//                     every hold the booking ever had is canceled (expired or released)
//   anything else, multiple or missing tickets, or any failed verification: no change
// Each correction re-reads the booking's payment rows immediately before writing and is skipped
// if anything changed; bookings changed in the last 10 minutes (including by pass A) are left
// for a later run.
//
// Identity: every Stripe object is checked before it is relied on. A PaymentIntent must have the
// expected id, this server's mode and the booking's reference in its metadata; a Checkout Session
// must have the expected id, this mode, the booking's reference, and (when both are known) the
// same PaymentIntent as the record. Missing or conflicting evidence: review only, no change.
//
// Capacity: each run checks at most MAX_ROWS_PER_RUN payment rows and MAX_BOOKINGS_PER_RUN
// bookings, continuing from where the previous run stopped (wrapping around), so every eligible
// item is reached within a bounded number of runs. Reads are paged until an empty page, so no
// server-side row limit can truncate them.
//
// It never captures, releases, cancels, renews or pays, and never creates a Checkout Session:
// Stripe is reached only through readOnlyStripe(), which exposes nothing but retrieve calls. It
// never changes pipeline stages, Website Tracking Status, Booking Confirmed or shipment status.
//
// AUTHORIZATION_RECONCILIATION_MODE: off (default; also for any invalid value) | observe (reads
// only; makes every decision exactly as active mode would and logs it; no database, HubSpot or
// Stripe changes) | active. Review items are logged (at most once a day each); no customer
// details are logged.
import supabase from '../supabaseClient.js';
import { getStripeClient, getStripeEnvironment } from '../utils/stripeClient.js';
import { getCardHoldStatusesForQuoteNumbers, writeCardHoldStatusToTicket, normalizeQuoteNumberForSearch } from '../utils/hubspotTickets.js';
import { resolveAmountMismatchHold } from '../utils/paymentAuthorizations.js';
import { getCancellationRequest } from '../utils/bookingCancellations.js';
import { isExpiryCancellationReason } from '../utils/authorizationExpiry.js';
import {
  handleCheckoutSessionCompleted,
  handleCheckoutSessionExpired,
  handlePaymentIntentCanceled,
  getCurrentExpectedAmountCents,
} from '../routes/stripeWebhookRouter.js';

export const RECONCILIATION_MODES = Object.freeze(['off', 'observe', 'active']);
export const HOUR_MS = 60 * 60 * 1000;
export const STARTUP_DELAY_MS = 5 * 60 * 1000;
export const PENDING_MIN_AGE_MS = 15 * 60 * 1000;
export const SETTLE_MS = 10 * 60 * 1000;
export const HUBSPOT_WINDOW_MS = 30 * 24 * HOUR_MS;
export const STUCK_MS = HOUR_MS;
export const REVIEW_REPEAT_MS = 24 * HOUR_MS;
export const MAX_ROWS_PER_RUN = 200;
export const MAX_BOOKINGS_PER_RUN = 500;
// Requested page size. Paging continues until an empty page, so a smaller server-side cap
// (PostgREST max-rows) only means more pages, never missing rows.
const PAGE_SIZE = 1000;

const PREFIX = '[authorization-reconciliation]';
const ROW_COLUMNS = 'id, reference_id, status, livemode, stripe_payment_intent_id, stripe_checkout_session_id, authorized_at, created_at, updated_at';
const STRIPE_STATES_TO_CHECK = ['pending', 'authorized', 'amount_mismatch', 'capturing', 'canceling', 'capture_uncertain', 'cancel_uncertain'];
// Any of these on a booking means its card-hold state is not conclusive (or is captured): no change.
const NOT_CONCLUSIVE = new Set(['pending', 'capturing', 'captured', 'capture_uncertain', 'canceling', 'cancel_uncertain', 'amount_mismatch']);
// Ended attempts that held money at some point. Each one's PaymentIntent must be identified and
// confirmed canceled; one that cannot be identified blocks the correction (it is never skipped).
const ENDED_HOLDS = new Set(['canceled', 'expired', 'duplicate_canceled', 'capture_failed']);
const AUTHORIZED = 'Authorized';
const NOT_AUTHORIZED = 'Not Authorized';

/** off | observe | active. Missing or invalid -> 'off'. */
export function parseReconciliationMode(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value === '') return { mode: 'off', invalid: false };
  return RECONCILIATION_MODES.includes(value) ? { mode: value, invalid: false } : { mode: 'off', invalid: true };
}

/**
 * The only Stripe access reconciliation has: reads. Every action that could move money or open a
 * payment (capture, cancel, confirm, create, update, expire) throws instead of running.
 */
export function readOnlyStripe(stripe) {
  const refuse = (name) => async () => { throw new Error(`Authorization reconciliation is read-only: ${name} is not allowed.`); };
  return Object.freeze({
    paymentIntents: Object.freeze({
      retrieve: (...args) => stripe.paymentIntents.retrieve(...args),
      capture: refuse('paymentIntents.capture'),
      cancel: refuse('paymentIntents.cancel'),
      confirm: refuse('paymentIntents.confirm'),
      create: refuse('paymentIntents.create'),
      update: refuse('paymentIntents.update'),
      incrementAuthorization: refuse('paymentIntents.incrementAuthorization'),
    }),
    checkout: Object.freeze({
      sessions: Object.freeze({
        retrieve: (...args) => stripe.checkout.sessions.retrieve(...args),
        create: refuse('checkout.sessions.create'),
        expire: refuse('checkout.sessions.expire'),
      }),
    }),
  });
}

const piIdOf = (v) => (typeof v === 'string' ? v : v?.id || null);
const signatureOf = (rows) => [...rows].sort((a, b) => a.id - b.id).map((r) => `${r.id}:${r.status}:${r.updated_at}`).join('|');

/** Why this Checkout Session cannot be trusted for this record, or null. */
export function checkoutSessionIdentityProblem(session, row, expectedLive) {
  if (!session || session.id !== row.stripe_checkout_session_id) return 'Stripe returned a different Checkout Session';
  if (session.livemode !== expectedLive) return 'the Checkout Session is in the other Stripe mode';
  if (session.client_reference_id !== row.reference_id) return 'the Checkout Session does not name this booking';
  if (session.metadata?.reference_id != null && session.metadata.reference_id !== row.reference_id) return 'the Checkout Session metadata names another booking';
  const sessionPi = piIdOf(session.payment_intent);
  if (sessionPi && row.stripe_payment_intent_id && sessionPi !== row.stripe_payment_intent_id) return 'the Checkout Session and this record name different PaymentIntents';
  return null;
}

/** Why this PaymentIntent cannot be trusted for this record, or null. */
export function paymentIntentIdentityProblem(pi, expectedId, row, expectedLive) {
  if (!pi || !expectedId || pi.id !== expectedId) return 'Stripe returned a different PaymentIntent';
  if (pi.livemode !== expectedLive) return 'the PaymentIntent is in the other Stripe mode';
  if (pi.metadata?.reference_id !== row.reference_id) return 'the PaymentIntent does not name this booking';
  return null;
}

/**
 * Up to `limit` items from `items` (sorted ascending by `key`), starting after `cursor` and
 * wrapping around. With no cursor yet (a fresh process), the start is derived from the clock so
 * that restarts do not keep re-checking the same first items.
 */
function nextBatch(items, key, cursor, limit, nowMs) {
  if (items.length <= limit) return { batch: items, cursor: null };
  let start;
  if (cursor == null) {
    start = (Math.floor(nowMs / HOUR_MS) * limit) % items.length;
  } else {
    start = items.findIndex((x) => key(x) > cursor);
    if (start === -1) start = 0;
  }
  const batch = [];
  for (let i = 0; i < limit; i++) batch.push(items[(start + i) % items.length]);
  return { batch, cursor: key(batch[batch.length - 1]) };
}

/**
 * Every row of a query, page by page, until a page comes back empty. Pages are ordered by
 * `orderBy`, which must be a unique column of the table (default `id`; e.g. `reference_id` for
 * booking_cancellations, whose primary key it is) so that paging is deterministic.
 */
export async function selectAll(build, { orderBy = 'id' } = {}) {
  const out = [];
  for (let from = 0; ;) {
    const { data, error } = await build().order(orderBy, { ascending: true }).range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    if (!data || data.length === 0) return out;
    out.push(...data);
    from += data.length;
  }
}

// onRunComplete (RA-01 Phase 2D): called with each run's summary after the run, e.g. by the
// internal alert module. It only reads the summary; any failure in it is logged and can never
// affect reconciliation. The summary carries, besides the counts:
//   issues          every review item of this run ({ key, message }), one per key
//   rowRefs         row id -> booking reference, for rows this run loaded
//   evaluatedRowIds rows this run positively checked (pass A completed, or Stripe identity verified)
//   okTicketRefs    bookings for which HubSpot returned exactly one ticket this run
//   ambiguityComplete / ambiguousKeys  the full capitalization-ambiguity check, when it completed
//   hubspotReadOk   true / false / null (not attempted) for this run's HubSpot read
//   runFailed       true when the run stopped on an error
// The run waits for onRunComplete at most afterRunWaitMs; if it has not finished by then it keeps
// going in the background and the run ends normally, so a stalled callback never blocks later runs.
export const AFTER_RUN_WAIT_MS = 2 * 60 * 1000;
export function createAuthorizationReconciler({ env = process.env, now = () => Date.now(), log = console, onRunComplete = null, afterRunWaitMs = AFTER_RUN_WAIT_MS } = {}) {
  const state = { running: false, reviewLoggedAt: new Map(), rowCursor: null, bookingCursor: null };

  function info(message) { log.log(`${PREFIX} ${message}`); }
  function review(key, message, summary) {
    if (summary) summary.review++;
    if (summary?.issues && !summary.issues.some((i) => i.key === key)) summary.issues.push({ key, message });
    const t = now();
    const last = state.reviewLoggedAt.get(key);
    if (last != null && t - last < REVIEW_REPEAT_MS) return;
    state.reviewLoggedAt.set(key, t);
    log.error(`${PREFIX} REVIEW: ${message}`);
  }
  function currentMode() {
    const { mode, invalid } = parseReconciliationMode(env.AUTHORIZATION_RECONCILIATION_MODE);
    if (invalid) log.error(`${PREFIX} AUTHORIZATION_RECONCILIATION_MODE has an unsupported value; treated as "off".`);
    return mode;
  }

  async function runOnce() {
    if (state.running) return null;
    const mode = currentMode();
    if (mode === 'off') return { mode, skipped: true };
    state.running = true;
    const summary = {
      mode, checked: 0, bookingsChecked: 0, corrected: 0, wouldCorrect: 0, review: 0, otherMode: 0, errors: 0,
      issues: [], rowRefs: new Map(), evaluatedRowIds: new Set(), okTicketRefs: new Set(),
      ambiguityComplete: false, ambiguousKeys: new Set(), hubspotReadOk: null, runFailed: false, expectedLive: null,
    };
    try {
      try {
        const stripe = readOnlyStripe(getStripeClient());
        const ctx = { mode, stripe, expectedLive: getStripeEnvironment() === 'live', summary, liveHolds: new Set() };
        summary.expectedLive = ctx.expectedLive;
        await reconcileWithStripe(ctx);
        await reconcileHubspot(ctx);
      } catch (err) {
        summary.errors++;
        summary.runFailed = true;
        log.error(`${PREFIX} run failed: ${err?.message || err}`);
      }
      info(`${mode} run: ${summary.checked} payment rows and ${summary.bookingsChecked} bookings checked, ${mode === 'active' ? `${summary.corrected} corrected` : `${summary.wouldCorrect} would be corrected`}, ${summary.review} for review, ${summary.otherMode} other-mode rows skipped, ${summary.errors} errors.`);
      if (onRunComplete) {
        let timer;
        const callback = Promise.resolve().then(() => onRunComplete(summary))
          .catch((err) => { log.error(`${PREFIX} after-run processing failed: ${err?.message || err}`); });
        const waited = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), afterRunWaitMs); timer.unref?.(); });
        const outcome = await Promise.race([callback.then(() => 'done'), waited]);
        clearTimeout(timer);
        if (outcome === 'timeout') log.error(`${PREFIX} after-run processing still running after ${afterRunWaitMs} ms; not waited for.`);
      }
    } finally {
      state.running = false;
    }
    return summary;
  }

  /**
   * The single place a decided correction is applied (active) or reported (observe). Both modes
   * reach it with the same description, so observe mode logs exactly what active mode would do.
   */
  async function act(ctx, description, apply) {
    if (ctx.mode !== 'active') {
      ctx.summary.wouldCorrect++;
      info(`observe: would ${description}.`);
      return null;
    }
    const outcome = await apply();
    ctx.summary.corrected++;
    info(`corrected: ${description} (${outcome}).`);
    return outcome;
  }

  async function retrieveOrReview(ctx, key, label, fn) {
    try {
      return await fn();
    } catch (err) {
      review(key, `${label} could not be verified in Stripe (${err?.message || err}); left unchanged.`, ctx.summary);
      return null;
    }
  }

  async function verifiedSession(ctx, row, label) {
    if (!row.stripe_checkout_session_id) {
      review(`row:${row.id}:noids`, `${label} has no Stripe Checkout Session id to verify.`, ctx.summary);
      return null;
    }
    const session = await retrieveOrReview(ctx, `row:${row.id}:verify`, label, () => ctx.stripe.checkout.sessions.retrieve(row.stripe_checkout_session_id));
    if (!session) return null;
    const problem = checkoutSessionIdentityProblem(session, row, ctx.expectedLive);
    if (problem) {
      review(`row:${row.id}:identity`, `${label}: ${problem}; left unchanged.`, ctx.summary);
      return null;
    }
    return session;
  }

  /** The record's PaymentIntent, identity-verified (by its id, else via its Checkout Session), or null. */
  async function verifiedPaymentIntent(ctx, row, label, { session = null } = {}) {
    let piId = row.stripe_payment_intent_id;
    if (!piId) {
      const s = session || (await verifiedSession(ctx, row, label));
      if (!s) return null;
      piId = piIdOf(s.payment_intent);
      if (!piId) {
        review(`row:${row.id}:nopi`, `${label}: no PaymentIntent to verify.`, ctx.summary);
        return null;
      }
    }
    const pi = await retrieveOrReview(ctx, `row:${row.id}:verify`, label, () => ctx.stripe.paymentIntents.retrieve(piId));
    if (!pi) return null;
    const problem = paymentIntentIdentityProblem(pi, piId, row, ctx.expectedLive);
    if (problem) {
      review(`row:${row.id}:identity`, `${label}: ${problem}; left unchanged.`, ctx.summary);
      return null;
    }
    ctx.summary.rowRefs.set(row.id, row.reference_id);
    ctx.summary.evaluatedRowIds.add(row.id);
    return pi;
  }

  // ---------------- Pass A: Stripe -> Supabase ----------------
  async function reconcileWithStripe(ctx) {
    const others = await selectAll(() => supabase.from('payment_authorizations').select('id').in('status', STRIPE_STATES_TO_CHECK).eq('livemode', !ctx.expectedLive));
    ctx.summary.otherMode = others.length;
    const rows = await selectAll(() => supabase.from('payment_authorizations').select(ROW_COLUMNS).in('status', STRIPE_STATES_TO_CHECK).eq('livemode', ctx.expectedLive));
    const { batch, cursor } = nextBatch(rows, (r) => r.id, state.rowCursor, MAX_ROWS_PER_RUN, now());
    state.rowCursor = cursor;
    for (const row of batch) {
      if (row.livemode !== ctx.expectedLive) { ctx.summary.otherMode++; continue; } // defense in depth
      ctx.summary.checked++;
      try {
        ctx.summary.rowRefs.set(row.id, row.reference_id);
        await reconcileRow(ctx, row);
        ctx.summary.evaluatedRowIds.add(row.id);
      } catch (err) {
        ctx.summary.errors++;
        review(`row:${row.id}:error`, `attempt #${row.id} (${row.reference_id}) could not be reconciled: ${err?.message || err}`, ctx.summary);
      }
    }
  }

  async function reconcileRow(ctx, row) {
    const label = `attempt #${row.id} (${row.reference_id})`;
    const age = now() - Date.parse(row.updated_at || row.created_at);
    switch (row.status) {
      case 'pending': return reconcilePending(ctx, row, label);
      case 'authorized': return reconcileAuthorized(ctx, row, label);
      case 'amount_mismatch': return reconcileMismatch(ctx, row, label);
      case 'capturing':
      case 'canceling':
        if (age > STUCK_MS) review(`row:${row.id}:stuck`, `${label} has been "${row.status}" for over an hour; check it in Stripe.`, ctx.summary);
        return undefined;
      default: // capture_uncertain, cancel_uncertain
        review(`row:${row.id}:uncertain`, `${label} is "${row.status}"; staff must confirm the outcome in Stripe.`, ctx.summary);
        return undefined;
    }
  }

  async function reconcilePending(ctx, row, label) {
    if (now() - Date.parse(row.created_at) < PENDING_MIN_AGE_MS) return;
    const session = await verifiedSession(ctx, row, label);
    if (!session) return;
    switch (session.status) {
      case 'open':
        return;
      case 'expired':
        await act(ctx, `close ${label}: its Checkout Session expired unpaid`, () => handleCheckoutSessionExpired(session));
        return;
      case 'complete':
        await recoverCompletedSession(ctx, row, label, session);
        return;
      default:
        review(`row:${row.id}:session-status`, `${label}: Checkout Session is in unexpected status "${session.status}".`, ctx.summary);
    }
  }

  /**
   * A completed Checkout Session whose webhook was missed. The same read-only checks decide the
   * outcome in both modes; active mode then runs the webhook's handler (reconciliation form),
   * which repeats every check itself.
   */
  async function recoverCompletedSession(ctx, row, label, session) {
    const pi = await verifiedPaymentIntent(ctx, { ...row, stripe_payment_intent_id: piIdOf(session.payment_intent) || row.stripe_payment_intent_id }, label, { session });
    if (!pi) return;
    if (pi.status !== 'requires_capture') {
      review(`row:${row.id}:completed-not-capturable`, `${label}: Checkout Session completed but its PaymentIntent is "${pi.status}"; left unchanged.`, ctx.summary);
      return;
    }
    if (await getCancellationRequest(row.reference_id)) {
      review(`row:${row.id}:canceled-booking`, `${label}: completed authorization for a canceled booking; not released by reconciliation. Use the cancellation flow.`, ctx.summary);
      return;
    }
    const expected = await getCurrentExpectedAmountCents(row.reference_id);
    if (expected == null) {
      review(`row:${row.id}:no-expected-amount`, `${label}: completed checkout but the expected amount cannot be derived; left unchanged.`, ctx.summary);
      return;
    }
    const predicted = pi.amount === expected ? 'authorized' : 'amount_mismatch';
    const description = predicted === 'authorized'
      ? `record the missed authorization for ${label}`
      : `record the missed checkout for ${label} as an amount mismatch (hold left in place)`;
    const outcome = await act(ctx, description, () => handleCheckoutSessionCompleted(session, { stripe: ctx.stripe, reconciliation: true }));
    if (predicted === 'amount_mismatch') review(`row:${row.id}:mismatch`, `${label}: authorized amount differs from the current price; hold left in place.`, ctx.summary);
    if (ctx.mode === 'active' && outcome !== predicted && outcome !== 'unchanged') {
      review(`row:${row.id}:completed-${outcome}`, `${label}: the completed-checkout handler decided "${outcome}" (expected "${predicted}").`, ctx.summary);
    }
  }

  async function reconcileAuthorized(ctx, row, label) {
    const pi = await verifiedPaymentIntent(ctx, row, label);
    if (!pi) return;
    switch (pi.status) {
      case 'requires_capture':
        ctx.liveHolds.add(row.id);
        return;
      case 'canceled': {
        const ended = isExpiryCancellationReason(pi.cancellation_reason) ? 'expired' : 'released';
        await act(ctx, `record that ${label}'s hold ${ended} in Stripe and unlock the booking if nothing else holds it`, () => handlePaymentIntentCanceled(pi, { reconciliation: true }));
        return;
      }
      case 'succeeded':
        review(`row:${row.id}:succeeded`, `${label} is recorded as authorized but Stripe shows it captured; staff review required.`, ctx.summary);
        return;
      default:
        review(`row:${row.id}:pi-status`, `${label} is recorded as authorized but Stripe shows "${pi.status}"; left unchanged.`, ctx.summary);
    }
  }

  async function reconcileMismatch(ctx, row, label) {
    const pi = await verifiedPaymentIntent(ctx, row, label);
    if (!pi) return;
    if (pi.status === 'canceled') {
      const status = isExpiryCancellationReason(pi.cancellation_reason) ? 'expired' : 'canceled';
      await act(ctx, `resolve ${label}'s amount mismatch: its hold ended in Stripe`, () => (row.stripe_payment_intent_id
        ? handlePaymentIntentCanceled(pi, { reconciliation: true })
        : resolveAmountMismatchHold(row.id, { status, stripeReason: pi.cancellation_reason, source: 'reconciliation' })));
      return;
    }
    review(`row:${row.id}:mismatch`, `${label}: unresolved amount mismatch; Stripe shows the hold as "${pi.status}". Needs staff review.`, ctx.summary);
  }

  // ---------------- Pass B: Supabase -> HubSpot ----------------
  async function loadRows(references) {
    const byRef = new Map(references.map((r) => [r, []]));
    for (let i = 0; i < references.length; i += 100) {
      const chunk = references.slice(i, i + 100);
      const rows = await selectAll(() => supabase.from('payment_authorizations').select(ROW_COLUMNS).in('reference_id', chunk));
      for (const row of rows) byRef.get(row.reference_id)?.push(row);
    }
    return byRef;
  }

  function expectedCardHold(ctx, rows) {
    if (!rows.length || rows.some((r) => r.livemode !== ctx.expectedLive)) return null;
    if (rows.some((r) => now() - Date.parse(r.updated_at || r.created_at) < SETTLE_MS)) return null;
    if (rows.some((r) => NOT_CONCLUSIVE.has(r.status))) return null;
    const authorized = rows.filter((r) => r.status === 'authorized');
    if (authorized.length > 1) return null;
    if (authorized.length === 1) return { expected: AUTHORIZED, authorizedRow: authorized[0] };
    const held = rows.filter((r) => ENDED_HOLDS.has(r.status));
    if (held.length === 0) return null; // never held money: nothing to conclude
    return { expected: NOT_AUTHORIZED, held };
  }

  /** Normalized references claimed by more than one distinct stored booking reference. */
  async function ambiguousReferenceKeys() {
    const stored = [
      ...(await selectAll(() => supabase.from('payment_authorizations').select('id, reference_id'))),
      ...(await selectAll(() => supabase.from('quotes').select('id, reference_id'))),
    ];
    const originals = new Map(); // normalized -> distinct original references
    for (const { reference_id: ref } of stored) {
      if (ref == null) continue;
      const key = normalizeQuoteNumberForSearch(ref);
      if (!originals.has(key)) originals.set(key, new Set());
      originals.get(key).add(ref);
    }
    return new Set([...originals].filter(([, refs]) => refs.size > 1).map(([key]) => key));
  }

  async function reconcileHubspot(ctx) {
    const since = new Date(now() - HUBSPOT_WINDOW_MS).toISOString();
    const live = await selectAll(() => supabase.from('payment_authorizations').select('id, reference_id').eq('status', 'authorized').eq('livemode', ctx.expectedLive));
    const recent = await selectAll(() => supabase.from('payment_authorizations').select('id, reference_id').gte('updated_at', since).eq('livemode', ctx.expectedLive));
    // Booking references that HubSpot cannot tell apart (they differ only in capitalization or
    // surrounding spaces) are found BEFORE any eligibility filtering or batching, across every
    // stored reference (all payment rows, any mode or status, and all quotes), and are review-only.
    // Stored references are never changed or combined.
    const ambiguous = await ambiguousReferenceKeys();
    ctx.summary.ambiguityComplete = true;
    ctx.summary.ambiguousKeys = ambiguous;
    const all = [];
    for (const ref of [...new Set([...live, ...recent].map((r) => r.reference_id))].sort()) {
      if (ambiguous.has(normalizeQuoteNumberForSearch(ref))) {
        review(`hubspot:${ref}:ambiguous`, `Quote Number ${ref} is ambiguous (another booking reference differs only in capitalization); Card Hold Status left unchanged.`, ctx.summary);
        continue;
      }
      all.push(ref);
    }
    const { batch: references, cursor } = nextBatch(all, (r) => r, state.bookingCursor, MAX_BOOKINGS_PER_RUN, now());
    state.bookingCursor = cursor;
    if (!references.length) return;
    ctx.summary.bookingsChecked = references.length;

    const rowsByRef = await loadRows(references);
    const candidates = [];
    for (const ref of references) {
      const rows = rowsByRef.get(ref) || [];
      const decision = expectedCardHold(ctx, rows);
      if (decision) candidates.push({ ref, decision, signature: signatureOf(rows) });
    }
    if (!candidates.length) return;

    let tickets;
    try {
      tickets = await getCardHoldStatusesForQuoteNumbers(candidates.map((c) => c.ref));
      ctx.summary.hubspotReadOk = true;
    } catch (err) {
      ctx.summary.hubspotReadOk = false;
      review('hubspot:unavailable', `HubSpot could not be read (${err?.message || err}); Card Hold Status left unchanged this run.`, ctx.summary);
      return;
    }

    for (const c of candidates) {
      const found = tickets.get(c.ref);
      if (Array.isArray(found) && found.length === 1) ctx.summary.okTicketRefs.add(c.ref);
      if (found === null) {
        review(`hubspot:${c.ref}:ambiguous`, `Quote Number ${c.ref} is ambiguous in HubSpot (another booking's reference differs only in capitalization); Card Hold Status left unchanged.`, ctx.summary);
        continue;
      }
      try {
        await reconcileTicket(ctx, c, found || []);
      } catch (err) {
        ctx.summary.errors++;
        review(`hubspot:${c.ref}:error`, `Card Hold Status for ${c.ref} could not be reconciled: ${err?.message || err}`, ctx.summary);
      }
    }
  }

  async function reconcileTicket(ctx, { ref, decision, signature }, tickets) {
    if (tickets.length === 0) {
      review(`hubspot:${ref}:none`, `no HubSpot ticket has Quote Number ${ref}; Card Hold Status cannot be checked.`, ctx.summary);
      return;
    }
    if (tickets.length > 1) {
      review(`hubspot:${ref}:many`, `${tickets.length} HubSpot tickets have Quote Number ${ref}; Card Hold Status left unchanged.`, ctx.summary);
      return;
    }
    const [ticket] = tickets;
    if (ticket.cardHoldStatus === decision.expected) return;

    // Conclusive, identity-verified proof from Stripe before any change.
    if (decision.expected === AUTHORIZED) {
      const r = decision.authorizedRow;
      if (!ctx.liveHolds.has(r.id)) {
        const pi = await verifiedPaymentIntent(ctx, r, `attempt #${r.id} (${ref})`);
        if (!pi) return;
        if (pi.status !== 'requires_capture') return; // pass A handles it (or reports it) when it reaches this row
      }
    } else {
      for (const r of decision.held) {
        const pi = await verifiedPaymentIntent(ctx, r, `attempt #${r.id} (${ref})`);
        if (!pi) return;
        if (pi.status !== 'canceled') {
          review(`row:${r.id}:ended-but-live`, `attempt #${r.id} (${ref}) is recorded as "${r.status}" but Stripe shows "${pi.status}"; Card Hold Status left unchanged.`, ctx.summary);
          return;
        }
      }
    }

    // Re-check the booking's payment rows immediately before writing.
    const fresh = (await loadRows([ref])).get(ref) || [];
    if (signatureOf(fresh) !== signature) {
      info(`skipped HubSpot Card Hold Status for ${ref}: its payment records changed during this run.`);
      return;
    }
    await act(ctx, `set HubSpot Card Hold Status for ${ref} to "${decision.expected}" (was "${ticket.cardHoldStatus ?? 'blank'}")`, async () => {
      const ok = await writeCardHoldStatusToTicket(ticket.ticketId, ref, decision.expected);
      if (!ok) throw new Error('HubSpot rejected the update');
      return 'written';
    });
  }

  function start({ setTimeoutImpl = setTimeout, setIntervalImpl = setInterval } = {}) {
    const mode = currentMode();
    if (mode === 'off') {
      info('off (set AUTHORIZATION_RECONCILIATION_MODE to observe or active to enable).');
      return null;
    }
    const first = setTimeoutImpl(() => void runOnce(), STARTUP_DELAY_MS);
    const every = setIntervalImpl(() => void runOnce(), HOUR_MS);
    first?.unref?.();
    every?.unref?.();
    info(`started in ${mode} mode (first run in 5 minutes, then hourly).`);
    return { first, every };
  }

  return { runOnce, start, state };
}
