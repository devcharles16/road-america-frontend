import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import supabase from '../supabaseClient.js';
import { verifyBookingToken } from '../utils/bookingLinks.js';
import { syncSelectedPackageToHubspot, syncBookingDetailsToHubspot } from '../utils/hubspotTickets.js';
import { getStripeClient } from '../utils/stripeClient.js';
import { hasActiveAuthorization, recordPendingAuthorization, getLatestConcludedAttemptId } from '../utils/paymentAuthorizations.js';
import { getCancellationRequest } from '../utils/bookingCancellations.js';
import { buildCheckoutIdempotencyKey, isCheckoutIdempotencyConflict } from '../utils/packagePricing.js';
import { resolveAuthorizationTerms } from '../utils/bookingTerms.js';
import { checkoutBlockedByAmountMismatch, AMOUNT_MISMATCH_CHECKOUT_MESSAGE } from '../utils/amountMismatchHold.js';
import { validateBookingDetails, upsertBookingDetails, confirmBookingRevision } from '../utils/bookingDetails.js';
import { sendRouteChangeReviewAlert } from '../notifications/adminAlerts.js';
import { describeReviewChanges, PREVIOUS_REVISION_COLUMNS } from '../utils/bookingReviewChanges.js';
import { bookingEmailLookupLimiter, bookingTokenLimiter } from '../middleware/rateLimit.js';
import { requestDiagnostics, diagnosticsEnabled } from '../utils/clientIp.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { eligiblePackages, isApprovedPricingStatus, isGoldOnlyDelivery, packageEligibility, pricingHoldReason, ELIGIBILITY_MESSAGES } from '../utils/quoteEligibility.js';
import { recordJourneyEvent, channelFrom, deviceClass } from '../utils/journeyEvents.js';
import { maskEmail } from '../utils/maskEmail.js';
import { contactOnFile, maskedContactOnFile, isContactOnFile } from '../utils/customerContact.js';

// Journey analytics helpers. Never awaited and never able to fail a request.
// `src` is the booking link's ?src= (web = confirmation screen, email = quote
// email); anything else is recorded as unknown, never assumed to be email.
function journey(req, referenceId, event, options = {}) {
  void recordJourneyEvent(referenceId, event, { device: deviceClass(req.get('user-agent')), ...options });
}
function journeyError(req, route) {
  const token = verifyBookingToken(req.body?.token);
  if (token.valid) journey(req, token.referenceId, 'booking_api_error', { detail: { route }, dedupeSuffix: `${route}:${Math.floor(Date.now() / 60000)}` });
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const router = express.Router();

// Rate limits for the booking API (the booking pages themselves are not
// limited). Reference + email lookups are stricter than booking-link calls.
const EMAIL_LOOKUP_PATHS = new Set(['/api/lookup', '/api/confirm']);
router.use('/api', (req, res, next) => {
  // req.path is relative to this mount, e.g. "/lookup".
  const limiter = EMAIL_LOOKUP_PATHS.has('/api' + req.path) ? bookingEmailLookupLimiter : bookingTokenLimiter;
  return limiter(req, res, next);
});

// Request diagnostics for requests that arrive through Netlify's proxy
// (shows whether the Netlify signature is present and valid).
// Administrators only, and OFF unless REQUEST_DIAGNOSTICS_ENABLED=true.
router.get('/api/admin/request-diagnostics', diagnosticsEnabled, requireAuth, requireRole('admin'), (req, res) => {
  res.set('Cache-Control', 'no-store');
  return res.json(requestDiagnostics(req));
});

const normalizeEmail = s => String(s || '').trim().toLowerCase();
const validRef = s => /^RA-\d{5,12}$/i.test(String(s || ''));
const safe = s => String(s ?? '').trim();

// Maps the real `quotes` columns to the fields this router needs. The five
// pricing columns are written by the HubSpot pricing-sync webhook
// (server/routes/hubspotSyncRouter.js) — until that sync runs for a given
// quote, pricingStatus is null here, which correctly fails closed below.
async function getQuote(referenceId) {
  const { data, error } = await supabase.from('quotes').select('*').eq('reference_id', referenceId).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    reference: data.reference_id,
    email: normalizeEmail(data.customer_email),
    vehicle: [data.vehicle_year, data.vehicle_make, data.vehicle_model].filter(Boolean).join(' '),
    pickup: [data.pickup_city, data.pickup_state].filter(Boolean).join(', '),
    delivery: [data.delivery_city, data.delivery_state].filter(Boolean).join(', '),
    transport: data.transport_type || 'Open transport',
    pickupWindow: data.pickup_window || 'To be confirmed',
    silverTotal: data.silver_total_price,
    silverFee: data.silver_paid_to_ra,
    silverCarrier: data.silver_paid_to_carrier,
    goldTotal: data.gold_total_price,
    pricingStatus: data.pricing_status,
    runningCondition: data.running_condition,
    modifications: data.vehicle_height_mod,
    // Server-side only (staff review email); never part of a customer-facing response.
    customerName: [data.first_name, data.last_name].filter(Boolean).join(' ') || data.customer_name || null,
    route: { pickup_city: data.pickup_city, pickup_state: data.pickup_state, delivery_city: data.delivery_city, delivery_state: data.delivery_state },
    // Approval and package eligibility, from the one shared rule (quoteEligibility.js).
    goldOnly: isGoldOnlyDelivery(data.delivery_state),
    eligiblePackages: eligiblePackages(data),
    // Manual-market pricing safeguard (quoteEligibility.js): approved, but not offered online.
    // 'usvi' | 'puerto_rico' | 'hawaii' | 'unrecognized_location', or null.
    holdReason: isApprovedPricingStatus(data.pricing_status) ? pricingHoldReason(data) : null,
    row: data,
  };
}

// Approved with complete pricing for at least one package.
function isBookable(quote) {
  return (quote?.eligiblePackages?.length ?? 0) > 0;
}

// The refusal for a quote that can't be booked online: the USVI review
// message while a USVI quote is held, otherwise the usual review message.
function reviewRefusal(quote, fallback = 'This quote requires review. Please contact our team.') {
  if (quote?.holdReason === 'usvi') return { status: 409, body: { error: ELIGIBILITY_MESSAGES.usvi_review, usviReview: true } };
  return { status: 409, body: { error: fallback } };
}

// A held booking that was already confirmed (its payment authorized) before
// the hold stays viewable through its booking link, for its own package only.
// The hold still refuses new selections, booking details and every new
// payment authorization.
async function canViewHeldConfirmedBooking(quote, pkg) {
  if (!quote?.holdReason) return false;
  const [{ data: selection, error: selErr }, { data: auth, error: authErr }] = await Promise.all([
    supabase.from('booking_selections').select('package').eq('reference_id', quote.reference).maybeSingle(),
    supabase.from('payment_authorizations').select('authorized_at').eq('reference_id', quote.reference).not('authorized_at', 'is', null).limit(1).maybeSingle(),
  ]);
  if (selErr) throw selErr;
  if (authErr) throw authErr;
  return Boolean(auth?.authorized_at) && selection?.package === pkg;
}

// The one online payment step a held quote still allows: renewing the card
// authorization of a booking the customer already confirmed (an earlier
// authorization of the selected package that Stripe confirmed), at exactly the
// amount accepted then. Never a new or changed amount: the current stored
// price is unverified for held markets. Refused (null) when there is no
// confirmed authorization, when the package is not allowed for the route
// (Silver on a USVI delivery), when the booking details have a revision
// pending or accepted since that authorization (staff handle it), or when the
// amount would differ. Returns { pkg, amountCents }.
async function heldConfirmedRenewal(quote) {
  if (!quote?.holdReason) return null;
  const { data: selection, error } = await supabase.from('booking_selections').select('package').eq('reference_id', quote.reference).maybeSingle();
  if (error) throw error;
  const pkg = selection?.package;
  if (pkg !== 'gold' && pkg !== 'silver') return null;
  if (pkg === 'silver' && quote.goldOnly) return null;
  const terms = await resolveAuthorizationTerms(quote.reference, pkg, quote);
  if (!terms.renewal || terms.revision !== null || terms.amountChanged) return null;
  const amountCents = Number(terms.previousAmountCents);
  if (!Number.isInteger(amountCents) || amountCents <= 0 || terms.amountCents !== amountCents) return null;
  return { pkg, amountCents };
}

// null when `pkg` may be offered/booked for this quote; otherwise the
// { status, body } to send. Refuses Silver for Gold-only quotes, with a
// pointer to Gold the booking page can show.
function packageRefusal(quote, pkg) {
  const result = packageEligibility(quote?.row, pkg);
  if (result.eligible) return null;
  if (result.reason === 'invalid_package') return { status: 400, body: { error: ELIGIBILITY_MESSAGES.invalid_package } };
  if (result.reason === 'gold_only') {
    return { status: 409, body: { error: ELIGIBILITY_MESSAGES.gold_only, goldOnly: true, eligiblePackages: ['gold'] } };
  }
  return { status: 409, body: { error: ELIGIBILITY_MESSAGES.not_approved } };
}

// Booking-page data for a package. For a booking renewing its authorization, the amounts shown
// are exactly what checkout will authorize (see resolveAuthorizationTerms), plus what changed
// since the customer's accepted authorization so the page can show it before they continue.
async function bookingResponse(quote, pkg) {
  const base = quoteToResponse(quote, pkg);
  const terms = await resolveAuthorizationTerms(quote.reference, pkg, quote);
  if (!terms.renewal) return base;
  const dollars = (c) => (c == null ? null : c / 100);
  const renewal = {
    previousAmount: dollars(terms.previousAmountCents),
    amountChanged: terms.amountChanged,
    revision: terms.revision,
  };
  return pkg === 'gold'
    ? { ...base, total: dollars(terms.amountCents), fee: dollars(terms.amountCents), renewal }
    : { ...base, fee: dollars(terms.amountCents), renewal };
}

function quoteToResponse(quote, pkg) {
  return {
    reference: quote.reference,
    vehicle: quote.vehicle,
    pickup: quote.pickup,
    delivery: quote.delivery,
    transport: quote.transport,
    pickupWindow: quote.pickupWindow,
    package: pkg,
    total: pkg === 'silver' ? quote.silverTotal : quote.goldTotal,
    fee: pkg === 'silver' ? quote.silverFee : quote.goldTotal,
    carrier: pkg === 'silver' ? quote.silverCarrier : 0,
    goldOnly: quote.goldOnly,
    eligiblePackages: quote.eligiblePackages,
    // Where the booking confirmation and shipment updates go, masked (never the full address).
    maskedEmail: maskEmail(quote.email),
    // "I am the pickup/delivery contact": masked name and phone only; the server fills in the real ones.
    contactOnFile: maskedContactOnFile(quote.row),
  };
}

router.get('/silver', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/booking.html'));
});
router.get('/gold', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/booking.html'));
});

// Primary path: the signed link HubSpot sends the customer. No email
// re-entry needed — the token itself is the credential, and it's bound to
// exactly one reference id, so it can't be used to reach another customer's
// quote (see server/utils/bookingLinks.js).
router.post('/api/lookup-by-token', async (req, res) => {
  try {
    const pkg = req.body?.package;
    if (!['silver', 'gold'].includes(pkg)) return res.status(400).json({ error: 'Invalid package.' });

    const result = verifyBookingToken(req.body?.token);
    if (!result.valid) {
      if (result.reason === 'expired') {
        return res.status(401).json({ error: 'This booking link has expired.', expired: true, reference: result.referenceId });
      }
      return res.status(401).json({ error: 'This booking link is not valid.' });
    }

    const quote = await getQuote(result.referenceId);
    if (!quote) return res.status(404).json({ error: 'We could not find that quote.' });
    const viewingHeldBooking = !isBookable(quote) && (await canViewHeldConfirmedBooking(quote, pkg));
    if (!isBookable(quote) && !viewingHeldBooking) { const r = reviewRefusal(quote); return res.status(r.status).json(r.body); }

    const refusal = viewingHeldBooking ? null : packageRefusal(quote, pkg);
    if (refusal) return res.status(refusal.status).json(refusal.body);

    const response = await bookingResponse(quote, pkg);
    const channel = channelFrom(req.body?.src);
    journey(req, result.referenceId, 'booking_opened', { channel, pkg, detail: { via: 'link' }, dedupeSuffix: `${channel}:${pkg}` });
    res.json(response);
  } catch (err) {
    console.error('Booking token lookup error', err);
    journeyError(req, 'lookup');
    res.status(500).json({ error: 'Unable to retrieve your quote right now.' });
  }
});

// Fallback path: manual quote reference + email entry, for links that have
// expired or were never followed directly (e.g. forwarded without the
// query string). Weaker than the signed-link path — kept only as a
// fallback, not the primary mechanism, per the prior security review.
router.post('/api/lookup', async (req, res) => {
  try {
    const reference = safe(req.body.reference).toUpperCase();
    const email = normalizeEmail(req.body.email);
    if (!validRef(reference) || !email || email.length > 254) return res.status(400).json({ error: 'Enter your quote reference and email.' });
    const quote = await getQuote(reference);
    if (!quote || !quote.email || quote.email !== email) return res.status(404).json({ error: 'We could not verify that quote and email combination.' });
    const viewingHeldBooking = !isBookable(quote) && (await canViewHeldConfirmedBooking(quote, req.body.package));
    if (!isBookable(quote) && !viewingHeldBooking) { const r = reviewRefusal(quote); return res.status(r.status).json(r.body); }
    const pkg = req.body.package;
    if (!['silver', 'gold'].includes(pkg)) return res.status(400).json({ error: 'Invalid package.' });
    const refusal = viewingHeldBooking ? null : packageRefusal(quote, pkg);
    if (refusal) return res.status(refusal.status).json(refusal.body);
    const response = await bookingResponse(quote, pkg);
    journey(req, reference, 'booking_opened', { channel: 'unknown', pkg, detail: { via: 'reference_lookup' }, dedupeSuffix: `lookup:${pkg}` });
    res.json(response);
  } catch (err) {
    console.error('Booking lookup error', err);
    res.status(500).json({ error: 'Unable to retrieve your quote right now.' });
  }
});

async function confirmSelection({ reference, email, pkg }) {
  const quote = await getQuote(reference);
  if (!quote) return { status: 404, body: { error: 'Quote could not be verified.' } };
  if (email && (!quote.email || quote.email !== email)) return { status: 404, body: { error: 'Quote could not be verified.' } };
  if (!isBookable(quote)) return reviewRefusal(quote, 'This quote requires manual review.');

  const refusal = packageRefusal(quote, pkg);
  if (refusal) return refusal;

  // Plain insert, not upsert — lets us distinguish "you already picked this
  // same package" (idempotent, succeed) from "you already picked the OTHER
  // package" (conflict, must not silently overwrite). The unique(reference_id)
  // constraint on booking_selections makes "first confirmed selection wins"
  // safe under concurrent requests: Postgres guarantees exactly one of two
  // racing inserts for the same reference_id succeeds.
  const { error: insertErr } = await supabase
    .from('booking_selections')
    .insert({ reference_id: reference, package: pkg, customer_email: email || quote.email });

  if (!insertErr) {
    // Fire only after the Supabase insert has actually succeeded. Not
    // awaited-and-propagated as an error — a HubSpot sync failure must not
    // turn into a failed booking confirmation for the customer, and a later
    // resubmit of this same confirmation will retry it (see below).
    await syncSelectedPackageToHubspot(reference, pkg);
    return { status: 200, firstSelection: true, body: { ok: true, message: 'Your package selection has been received. Our team will follow up with next steps.' } };
  }

  if (insertErr.code === '23505') {
    const { data: existing, error: selectErr } = await supabase
      .from('booking_selections')
      .select('package')
      .eq('reference_id', reference)
      .maybeSingle();
    if (selectErr) throw selectErr;

    if (existing?.package === pkg) {
      // Same package, resubmitted (double-click, retry, etc.) — idempotent.
      // Re-synced to HubSpot too, so a prior sync failure gets a retry.
      await syncSelectedPackageToHubspot(reference, pkg);
      return { status: 200, body: { ok: true, message: 'Your package selection has been received. Our team will follow up with next steps.' } };
    }
    return {
      status: 409,
      body: { error: `A package has already been selected for this quote (${existing?.package || 'unknown'}). Contact us if you need to change it.` },
    };
  }

  throw insertErr;
}

router.post('/api/confirm-by-token', async (req, res) => {
  try {
    const pkg = safe(req.body?.package).toLowerCase();
    if (!['silver', 'gold'].includes(pkg)) return res.status(400).json({ error: 'Invalid request.' });

    const result = verifyBookingToken(req.body?.token);
    if (!result.valid) {
      if (result.reason === 'expired') return res.status(401).json({ error: 'This booking link has expired.', expired: true });
      return res.status(401).json({ error: 'This booking link is not valid.' });
    }

    const outcome = await confirmSelection({ reference: result.referenceId, email: null, pkg });
    if (outcome.firstSelection) journey(req, result.referenceId, 'package_selected', { channel: channelFrom(req.body?.src), pkg });
    res.status(outcome.status).json(outcome.body);
  } catch (err) {
    console.error('Booking confirmation error', err);
    journeyError(req, 'confirm');
    res.status(500).json({ error: 'We could not confirm your selection. Please contact our team.' });
  }
});

router.post('/api/confirm', async (req, res) => {
  try {
    const reference = safe(req.body.reference).toUpperCase();
    const email = normalizeEmail(req.body.email);
    const pkg = safe(req.body.package).toLowerCase();
    if (!validRef(reference) || !email || !['silver', 'gold'].includes(pkg)) return res.status(400).json({ error: 'Invalid request.' });

    const outcome = await confirmSelection({ reference, email, pkg });
    if (outcome.firstSelection) journey(req, reference, 'package_selected', { channel: 'unknown', pkg });
    res.status(outcome.status).json(outcome.body);
  } catch (err) {
    console.error('Booking confirmation error', err);
    res.status(500).json({ error: 'We could not confirm your selection. Please contact our team.' });
  }
});

async function getConfirmedPackage(referenceId) {
  const { data, error } = await supabase
    .from('booking_selections')
    .select('package')
    .eq('reference_id', referenceId)
    .maybeSingle();
  if (error) throw error;
  return data?.package || null;
}

// A selection recorded before a package became ineligible (for example a
// Silver selection on a Gold-only quote) can't move forward online.
const INELIGIBLE_SELECTION_MESSAGE =
  'The package selected for this quote is not available for this shipment. Please contact our team to update your booking.';

// Guided booking details: pickup/delivery address, contacts, vehicle
// availability, terms acceptance. Token-only — no email-fallback path.
// This step collects street addresses and phone numbers, which is more
// sensitive than the existing package-confirmation step, so it does not
// carry over the confirm/lookup routes' weaker email-fallback pattern.
router.post('/api/submit-details-by-token', async (req, res) => {
  try {
    const result = verifyBookingToken(req.body?.token);
    if (!result.valid) {
      if (result.reason === 'expired') return res.status(401).json({ error: 'This booking link has expired.', expired: true });
      return res.status(401).json({ error: 'This booking link is not valid.' });
    }
    const referenceId = result.referenceId;

    const quote = await getQuote(referenceId);
    if (!quote) return res.status(404).json({ error: 'We could not find that quote.' });
    if (!isBookable(quote)) { const r = reviewRefusal(quote); return res.status(r.status).json(r.body); }
    const confirmedPackage = await getConfirmedPackage(referenceId);
    if (!confirmedPackage) {
      return res.status(409).json({ error: 'Please select a package before continuing.' });
    }
    if (!packageEligibility(quote.row, confirmedPackage).eligible) {
      return res.status(409).json({ error: INELIGIBLE_SELECTION_MESSAGE, goldOnly: quote.goldOnly || undefined });
    }

    // "I am the pickup/delivery contact": the server fills in the customer's own name and phone
    // from the quote. The browser never receives them (it only ever shows a masked version).
    const body = { ...(req.body || {}) };
    for (const side of ['pickup', 'delivery']) {
      if (body[`${side}ContactSelf`] !== true) continue;
      const own = contactOnFile(quote.row);
      if (!own) {
        return res.status(400).json({ error: `We couldn't use the contact details on your quote. Please enter the ${side} contact's name and phone number.`, field: `${side}ContactName` });
      }
      body[`${side}ContactName`] = own.name;
      body[`${side}ContactPhone`] = own.phone;
    }

    const validation = validateBookingDetails(body);
    if (!validation.valid) return res.status(400).json({ error: validation.error });
    const { fields } = validation;

    // actorType/actorId are NOT read from req.body anywhere in this file —
    // this customer-facing endpoint always writes as 'customer' (the
    // upsertBookingDetails default below). An employee-assisted editing
    // endpoint, when built, must derive actorType/actorId from the
    // authenticated session, never from the request body.
    // The revision on file before this submission, for the staff review email only. The
    // database function below makes the review decision on its own locked copy of the row.
    let previous = null;
    try {
      const { data, error } = await supabase
        .from('booking_details')
        .select(PREVIOUS_REVISION_COLUMNS)
        .eq('reference_id', referenceId)
        .maybeSingle();
      if (error) throw error;
      previous = data || null;
    } catch (err) {
      console.error(`Could not read previous booking details for ${referenceId}:`, err.message);
    }

    const outcome = await upsertBookingDetails(referenceId, fields);

    if (outcome.locked) {
      return res.status(409).json({
        error: 'Your booking details are finalized and can no longer be edited online. Please contact our team for any corrections.',
        locked: true,
      });
    }

    // Staff are emailed when a submission puts the booking in review, and again whenever the
    // customer changes something while the review is still open, so the email always matches a
    // revision staff can approve.
    if (outcome.status === 'review_required') {
      const changes = describeReviewChanges(previous, fields, quote.route);
      const updatedWhilePending = !outcome.justEnteredReview;
      if (outcome.justEnteredReview || changes.some((c) => c.changed)) {
        try {
          await sendRouteChangeReviewAlert({
            referenceId,
            customerName: quote.customerName,
            revision: outcome.revision,
            updatedWhilePending,
            changes,
            previousInstructions: previous ? (previous.special_instructions ?? '') : null,
            newInstructions: fields.specialInstructions ?? '',
          });
        } catch (err) {
          console.error('Material-change review alert failed for', referenceId, err);
        }
      }
    }

    // Pickup/Delivery POC, Earliest Pickup Date, Special Instructions
    // only — Customer Card Hold Status is deliberately never touched
    // here. It has exactly one pair of writers, the Stripe webhook's
    // authorization/cancellation handlers, so this sync (which can be
    // delayed or retried) can never overwrite a confirmed authorization.
    try {
      await syncBookingDetailsToHubspot(referenceId, fields);
    } catch (err) {
      console.error(`HubSpot booking-details sync failed for ${referenceId}:`, err.message);
    }

    // Both halves are required: status alone doesn't prove the latest
    // revision was ever confirmed, and pendingCustomerConfirmation alone
    // doesn't prove staff approved it. See booking_details_setup.sql.
    const readyForPayment = outcome.status === 'ready_for_payment' && !outcome.pendingCustomerConfirmation;

    journey(req, referenceId, 'booking_details_submitted', { pkg: confirmedPackage, detail: { review_required: outcome.status === 'review_required' } });
    return res.json({
      ok: true,
      status: outcome.status,
      readyForPayment,
      reviewRequired: outcome.status === 'review_required',
      pendingCustomerConfirmation: outcome.pendingCustomerConfirmation,
      revision: outcome.revision,
    });
  } catch (err) {
    console.error('Booking details submission error', err);
    journeyError(req, 'details');
    res.status(500).json({ error: 'We could not save your booking details right now.' });
  }
});

// Confirms a specific revision of this booking's details, clearing
// pending_customer_confirmation only if the revision named still matches
// what's currently on the row. Token-only, same reasoning as the submit
// endpoint.
router.post('/api/confirm-revision-by-token', async (req, res) => {
  try {
    const result = verifyBookingToken(req.body?.token);
    if (!result.valid) {
      if (result.reason === 'expired') return res.status(401).json({ error: 'This booking link has expired.', expired: true });
      return res.status(401).json({ error: 'This booking link is not valid.' });
    }

    const revision = Number(req.body?.revision);
    if (!Number.isInteger(revision) || revision < 1) {
      return res.status(400).json({ error: 'A valid revision number is required.' });
    }

    const outcome = await confirmBookingRevision(result.referenceId, revision);
    if (!outcome.confirmed) {
      if (outcome.reason === 'stale_revision') {
        return res.status(409).json({
          error: 'Your booking details have changed since you last reviewed them. Please review the latest version before confirming.',
          currentRevision: outcome.currentRevision,
        });
      }
      return res.status(404).json({ error: 'We could not find that booking.' });
    }

    return res.json({ ok: true, confirmedRevision: outcome.currentRevision });
  } catch (err) {
    console.error('Booking revision confirmation error', err);
    res.status(500).json({ error: 'We could not confirm your booking details right now.' });
  }
});

// Prefill/resume support: returns the previously-saved booking details, if
// any, for this token's reference — including status and
// pending_customer_confirmation, so the client can decide whether to
// re-show the form, jump straight to payment, or show a review-pending
// banner, instead of always starting from a blank form. Also reports the
// confirmed package (if any) even when no booking_details row exists yet —
// a reference can have a confirmed booking_selections row with nothing in
// booking_details (e.g. confirmed before this step existed, or an earlier
// visit that didn't get that far), and the client needs that to resume
// straight into the details form instead of re-showing "Confirm selection".
// Token-only.
router.post('/api/booking-details-by-token', async (req, res) => {
  try {
    const result = verifyBookingToken(req.body?.token);
    if (!result.valid) {
      if (result.reason === 'expired') return res.status(401).json({ error: 'This booking link has expired.', expired: true });
      return res.status(401).json({ error: 'This booking link is not valid.' });
    }

    const [detailsResult, selectionResult] = await Promise.all([
      supabase
        .from('booking_details')
        .select('pickup_address, pickup_unit, pickup_city, pickup_state, pickup_zip, pickup_contact_name, pickup_contact_phone, delivery_address, delivery_unit, delivery_city, delivery_state, delivery_zip, delivery_contact_name, delivery_contact_phone, vehicle_available_date, special_instructions, status, revision, pending_customer_confirmation')
        .eq('reference_id', result.referenceId)
        .maybeSingle(),
      supabase.from('booking_selections').select('package').eq('reference_id', result.referenceId).maybeSingle(),
    ]);
    if (detailsResult.error) throw detailsResult.error;
    if (selectionResult.error) throw selectionResult.error;

    // A saved contact that is the customer's own contact on file comes back masked, with a flag,
    // so a booking link never reveals the customer's full name and phone number.
    let details = detailsResult.data || null;
    if (details) {
      const quote = await getQuote(result.referenceId);
      details = { ...details };
      for (const side of ['pickup', 'delivery']) {
        const self = isContactOnFile(quote?.row, details[`${side}_contact_name`], details[`${side}_contact_phone`]);
        details[`${side}_contact_self`] = self;
        if (self) {
          details[`${side}_contact_name`] = null;
          details[`${side}_contact_phone`] = null;
        }
      }
    }

    res.json({ details, confirmedPackage: selectionResult.data?.package || null });
  } catch (err) {
    console.error('Booking details lookup error', err);
    res.status(500).json({ error: 'Unable to retrieve your booking details right now.' });
  }
});

// Journey analytics for the booking page's pickup and delivery steps, so drop-off can be
// measured at each step. Booking link only; records nothing but the step reached (once per
// quote, whatever the number of visits) and never fails the page.
const BOOKING_STEP_EVENTS = { pickup: 'booking_pickup_started', delivery: 'booking_delivery_started' };
router.post('/api/booking-step-by-token', (req, res) => {
  const event = BOOKING_STEP_EVENTS[req.body?.step];
  if (!event) return res.status(400).json({ error: 'Invalid request.' });
  const result = verifyBookingToken(req.body?.token);
  if (!result.valid) return res.status(401).json({ error: 'This booking link is not valid.' });
  const pkg = req.body?.package === 'silver' || req.body?.package === 'gold' ? req.body.package : undefined;
  journey(req, result.referenceId, event, { channel: channelFrom(req.body?.src), pkg });
  res.status(204).end();
});

// Shown on Stripe's page above the Book button. Stripe-hosted Checkout, no customer email prefill
// (the booking link is the only credential, so a forwarded link must not reveal the address).
export const CHECKOUT_AUTHORIZATION_MESSAGE =
  'Your card will be authorized for this amount, not charged. We charge it only after a carrier accepts your shipment and we confirm the carrier assignment.';

// Creates a Stripe Checkout Session (manual capture — an authorization
// hold, never an immediate charge) for the package already confirmed in
// booking_selections, and the guided booking details already confirmed as
// ready for payment. The amount and package are both read server-side
// from Supabase, never from the request body — req.body.package, if a
// client ever sent one, is never consulted anywhere in this handler.
router.post('/api/create-checkout-session-by-token', async (req, res) => {
  try {
    const result = verifyBookingToken(req.body?.token);
    if (!result.valid) {
      if (result.reason === 'expired') return res.status(401).json({ error: 'This booking link has expired.', expired: true });
      return res.status(401).json({ error: 'This booking link is not valid.' });
    }
    const referenceId = result.referenceId;

    // An unresolved amount mismatch means Stripe still (or possibly still)
    // holds an authorization this booking does not accept: never offer
    // another. Checked first, so that if Stripe confirms the hold has ended
    // (the row is then resolved), every eligibility check below runs on
    // current data. Reads Stripe only; never captures or releases.
    if (await checkoutBlockedByAmountMismatch(getStripeClient, referenceId)) {
      return res.status(409).json({ error: AMOUNT_MISMATCH_CHECKOUT_MESSAGE });
    }

    const quote = await getQuote(referenceId);
    if (!quote) return res.status(404).json({ error: 'We could not find that quote.' });
    // Held quote: only the renewal of an already-confirmed booking, at its accepted amount.
    const heldRenewal = isBookable(quote) ? null : await heldConfirmedRenewal(quote);
    if (!isBookable(quote) && !heldRenewal) { const r = reviewRefusal(quote); return res.status(r.status).json(r.body); }
    // A canceled booking never takes a new card hold.
    if (await getCancellationRequest(referenceId)) {
      return res.status(409).json({ error: 'This booking has been canceled. Please contact our team if you would like to book again.' });
    }

    const { data: selection, error: selectionErr } = await supabase
      .from('booking_selections')
      .select('package')
      .eq('reference_id', referenceId)
      .maybeSingle();
    if (selectionErr) throw selectionErr;
    if (!selection) return res.status(409).json({ error: 'Please select a package before continuing to payment.' });
    const pkg = selection.package;
    // Payment is only ever authorized for a package this quote may be booked
    // with (for example, never Silver on a Gold-only quote, even if a Silver
    // selection was recorded earlier).
    if (!heldRenewal && !packageEligibility(quote.row, pkg).eligible) {
      return res.status(409).json({ error: INELIGIBLE_SELECTION_MESSAGE, goldOnly: quote.goldOnly || undefined });
    }

    // Guided booking details (pickup/delivery address, contacts,
    // availability, terms) must be confirmed and clear of any pending
    // material-change review before Stripe is ever reached. This is the
    // one new gate on the existing, already-verified Stripe flow — it
    // does not change amount computation, session creation, or webhook
    // handling for a reference that already passes it.
    const { data: details, error: detailsErr } = await supabase
      .from('booking_details')
      .select('status, pending_customer_confirmation')
      .eq('reference_id', referenceId)
      .maybeSingle();
    if (detailsErr) throw detailsErr;
    if (!details || details.status !== 'ready_for_payment' || details.pending_customer_confirmation) {
      return res.status(409).json({ error: 'Please complete your pickup and delivery details before continuing to payment.' });
    }

    if (await hasActiveAuthorization(referenceId)) {
      return res.status(409).json({ error: 'This booking has already been authorized for payment.' });
    }

    // Current pricing for a first authorization; on renewal, the accepted Gold amount (Silver:
    // current amount, with any change acknowledged below) unless the customer has confirmed a
    // revised booking.
    const { amountCents, amountChanged } = await resolveAuthorizationTerms(referenceId, pkg, quote);
    if (amountCents == null) {
      return res.status(409).json({ error: 'Pricing is not ready. Please contact our team.' });
    }
    // Defense in depth: a held renewal authorizes only the accepted amount.
    if (heldRenewal && (pkg !== heldRenewal.pkg || amountChanged || amountCents !== heldRenewal.amountCents)) {
      const r = reviewRefusal(quote); return res.status(r.status).json(r.body);
    }
    // If the amount differs from the customer's earlier accepted authorization, the booking page
    // shows the change and sends back the exact amount displayed. Authorizing that amount in Stripe
    // is the customer's acceptance; a mismatch means they haven't seen the current amount.
    if (amountChanged && Number(req.body?.acceptedAmountCents) !== amountCents) {
      return res.status(409).json({
        error: 'The amount for your booking has changed. Please review the updated amount on this page before continuing.',
        amountChanged: true,
      });
    }

    const baseUrl = process.env.BOOKING_SITE_URL || 'https://www.roadamericatransport.com';
    const rawToken = req.body.token;
    const stripe = getStripeClient();

    // See buildCheckoutIdempotencyKey for why this is deterministic rather
    // than random. Stripe retains idempotency keys for 24h, matching this
    // Checkout Session's own expiry window. The key also names the attempt
    // (the latest concluded authorization row), so a renewal after an
    // expired or released hold never gets the earlier, finished session back.
    const priorAttemptId = await getLatestConcludedAttemptId(referenceId);
    const idempotencyKey = buildCheckoutIdempotencyKey({ referenceId, pkg, amountCents, priorAttemptId });
    let session;
    try {
      session = await stripe.checkout.sessions.create({
      mode: 'payment',
      // payment_method_types is no longer accepted on Checkout Session
      // creation for this account — Stripe rejects it with a 400
      // ("Payment methods are now managed from your Dashboard settings").
      // Omitting it lets Stripe use whatever's enabled in Settings ->
      // Payment methods instead. Stripe itself automatically excludes any
      // enabled method that doesn't support capture_method: 'manual' from
      // a given session, so this is safe without re-adding the parameter —
      // but see the deployment report for what to verify in the Dashboard.
      client_reference_id: referenceId,
      // Stripe's button reads "Book"; the message says the card is authorized, not charged.
      submit_type: 'book',
      custom_text: { submit: { message: CHECKOUT_AUTHORIZATION_MESSAGE } },
      metadata: { reference_id: referenceId, package: pkg },
      payment_intent_data: {
        capture_method: 'manual',
        metadata: { reference_id: referenceId, package: pkg },
      },
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: {
            name: `${pkg === 'gold' ? 'Gold' : 'Silver'} package booking authorization — ${referenceId}`,
          },
          unit_amount: amountCents,
        },
        quantity: 1,
      }],
      success_url: `${baseUrl}/book/${pkg}?token=${encodeURIComponent(rawToken)}&payment=success`,
      cancel_url: `${baseUrl}/book/${pkg}?token=${encodeURIComponent(rawToken)}&payment=canceled`,
    }, { idempotencyKey });
    } catch (createErr) {
      // Same attempt, but Stripe refused to replay it: the key is still in
      // use by a concurrent request, or this retry differs from the first
      // request (e.g. a newer booking link, which changes the return URLs).
      // Nothing new was created; the attempt already open stays the only one.
      if (isCheckoutIdempotencyConflict(createErr)) {
        return res.status(409).json({ error: 'A payment attempt for this booking is already in progress. Please wait a moment and try again.' });
      }
      throw createErr;
    }

    try {
      await recordPendingAuthorization({
        referenceId,
        pkg,
        stripeCheckoutSessionId: session.id,
        stripePaymentIntentId: session.payment_intent || null,
        amountCents,
        currency: 'usd',
        livemode: session.livemode,
      });
    } catch (insertErr) {
      // Two distinct conflicts are possible here, and only one of them is
      // actually a problem:
      //   - stripe_checkout_session_id already recorded: Stripe's own
      //     idempotency dedup (see idempotencyKey above) returned the
      //     identical, already-recorded session — the common double-
      //     click/retry case. Not an error; the row already exists and
      //     session.url is still correct to return as-is.
      //   - payment_authorizations_active_reference_idx (see
      //     payment_authorizations_dedupe.sql): a DIFFERENT active
      //     (pending or authorized) attempt for this same reference
      //     already exists. That means Stripe just created a genuinely
      //     new, live, payable session for a booking that must only ever
      //     have one active attempt at a time — since it was never
      //     recorded, nothing else will ever reference it, so expire it
      //     immediately rather than silently leaving an un-tracked,
      //     payable session behind.
      if (insertErr.code === '23505' && String(insertErr.message || '').includes('active_reference')) {
        try {
          await stripe.checkout.sessions.expire(session.id);
        } catch (expireErr) {
          console.error(`Failed to expire orphaned duplicate Checkout Session ${session.id} for ${referenceId}:`, expireErr);
        }
        return res.status(409).json({ error: 'A payment attempt for this booking is already in progress. Please wait a moment and try again.' });
      }
      if (insertErr.code !== '23505') throw insertErr;
      // Else: conflict was on stripe_checkout_session_id — fine, fall through.
    }

    journey(req, referenceId, 'checkout_started', { channel: channelFrom(req.body?.src), pkg, detail: { amount_cents: amountCents }, dedupeSuffix: session.id });
    res.json({ url: session.url });
  } catch (err) {
    console.error('Create checkout session error', err);
    journeyError(req, 'checkout');
    res.status(500).json({ error: 'Unable to start payment authorization right now.' });
  }
});

// Shipment progress for the booking confirmation timeline, from the staff-maintained tracking
// status (shipment first, then the quote before conversion), the same sources as /api/track.
// Coarse milestones only.
const MILESTONE_BY_STATUS = {
  'Carrier Assigned': 'carrier_assigned', 'Driver Assigned': 'carrier_assigned',
  'In Transit': 'in_transit', Delivered: 'delivered', Canceled: 'canceled', Cancelled: 'canceled',
};
export function milestoneFromTrackingStatus(status) {
  return MILESTONE_BY_STATUS[String(status ?? '').trim()] || null;
}
async function shipmentMilestone(referenceId) {
  try {
    const { data: shipment } = await supabase.from('shipments').select('status').eq('reference_id', referenceId).maybeSingle();
    if (shipment) return milestoneFromTrackingStatus(shipment.status);
    const { data: quote } = await supabase.from('quotes').select('website_tracking_status').eq('reference_id', referenceId).maybeSingle();
    return milestoneFromTrackingStatus(quote?.website_tracking_status);
  } catch {
    return null;
  }
}

// Lets booking.html poll the real, server-confirmed authorization status
// after returning from Stripe Checkout — the redirect itself proves
// nothing (a customer can navigate to the success URL without having
// completed payment), so this is what the UI actually trusts, not the
// URL it landed on. Returns the most recent attempt for this reference,
// since repeated checkout attempts are expected (abandoned sessions).
router.post('/api/payment-status-by-token', async (req, res) => {
  try {
    const result = verifyBookingToken(req.body?.token);
    if (!result.valid) {
      if (result.reason === 'expired') return res.status(401).json({ error: 'This booking link has expired.', expired: true });
      return res.status(401).json({ error: 'This booking link is not valid.' });
    }

    const { data, error } = await supabase
      .from('payment_authorizations')
      .select('status, package, amount_cents, authorized_at')
      .eq('reference_id', result.referenceId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;

    // Only once a card hold exists: the confirmation page's timeline never runs ahead of it.
    const milestone = data && ['authorized', 'capturing', 'captured', 'capture_uncertain'].includes(data.status)
      ? await shipmentMilestone(result.referenceId)
      : null;
    res.json({ authorization: data || null, milestone });
  } catch (err) {
    console.error('Payment status lookup error', err);
    res.status(500).json({ error: 'Unable to check payment status right now.' });
  }
});

export default router;
