// Customer Journey & Conversion metrics for the Admin Dashboard, computed
// from journey_events rows (and, for money, payment_authorizations rows).
// Pure: no database, clock or network access, so every definition below is
// unit tested.
//
// Cohort: journeys whose quote_submitted falls in [from, to). Each cohort
// journey is followed through every later event, whenever it happened.
// Every count is a count of distinct quotes (journeys), never of rows.
//
// Funnel: quote-level progression through the stages every booking passes,
// whichever channel it uses. A quote that reached a later stage counts as
// having passed the earlier ones (an event may be missing, for example when a
// booking started before analytics existed), so a drop-off is never negative.
// Website price views are NOT a funnel stage: email bookings never need them.
// They are reported separately as website exposure.

const DAY_MS = 86_400_000;
export const WAIT_BUCKETS = ['0-30s', '30-60s', '1-2m', '2-3m', '3-5m', '5-10m', '10m+'];
export const PACKAGES = ['silver', 'gold'];

const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const t = (row) => Date.parse(row.occurred_at);

function stats(values) {
  const v = values.filter((x) => Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
  if (!v.length) return { count: 0, medianSeconds: null, averageSeconds: null, p90Seconds: null };
  const q = (p) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))];
  const median = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return { count: v.length, medianSeconds: Math.round(median), averageSeconds: Math.round(v.reduce((s, x) => s + x, 0) / v.length), p90Seconds: Math.round(q(0.9)) };
}

// ---------------------------------------------------------------------------
// Traffic attribution: normalized source and medium (raw values stay stored).
// ---------------------------------------------------------------------------
// Equivalent hosts and utm_source spellings, by evidence of the same network.
const SOURCE_ALIASES = [
  [/^(www\.|m\.)?google\.[a-z.]+$|^google$/, 'google'],
  [/^(www\.|m\.|l\.|lm\.)?facebook\.com$|^(fb|facebook)$/, 'facebook'],
  [/^(www\.|l\.)?instagram\.com$|^(ig|instagram)$/, 'instagram'],
  [/^(www\.)?bing\.com$|^bing$/, 'bing'],
  [/^(search\.)?yahoo\.[a-z.]+$|^yahoo$/, 'yahoo'],
  [/^(www\.)?duckduckgo\.com$|^duckduckgo$/, 'duckduckgo'],
  [/^(www\.)?(t\.co|twitter\.com|x\.com)$|^(twitter|x)$/, 'x (twitter)'],
  [/^(www\.)?youtube\.com$|^youtube$/, 'youtube'],
];
const CLICK_NETWORK = { google: 'google', meta: 'facebook', microsoft: 'bing' };

export function normalizeSourceName(value) {
  const s = String(value ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!s) return null;
  for (const [re, name] of SOURCE_ALIASES) if (re.test(s)) return name;
  return s.replace(/^www\./, '');
}

/**
 * { source, medium } for a quote's first-touch attribution.
 * Medium is never inferred as paid: utm_medium as tagged; "ad click (click id)"
 * only when an ad network's click id was present; "referral" for an untagged
 * referring site; "(none)" for direct visits.
 */
export function attributionOf(detail = {}) {
  const fromUtm = normalizeSourceName(detail.utm_source);
  const fromRef = normalizeSourceName(detail.referrer_host);
  const fromClick = CLICK_NETWORK[detail.click_id] || null;
  const source = fromUtm || fromClick || fromRef || 'direct';
  let medium;
  if (detail.utm_medium) medium = String(detail.utm_medium).trim().toLowerCase();
  else if (detail.click_id) medium = 'ad click (click id)';
  else if (fromRef) medium = 'referral';
  else medium = '(none)';
  return { source, medium };
}

/** Kept for compatibility: the normalized source label. */
export function sourceLabel(detail = {}) {
  return attributionOf(detail).source;
}

// ---------------------------------------------------------------------------

const FUNNEL = [
  ['quote_submitted', 'Quote requests'],
  ['pricing_approved', 'Pricing approved'],
  ['booking_opened', 'Booking page opened (website or email)'],
  ['package_selected', 'Package selected'],
  ['booking_pickup_started', 'Pickup details step reached'],
  ['booking_delivery_started', 'Delivery details step reached'],
  ['booking_details_submitted', 'Booking details submitted'],
  ['checkout_started', 'Payment authorization started'],
  ['payment_authorized', 'Booking confirmed (payment authorized)'],
  ['payment_captured', 'Payment captured'],
];
const STAGE_INDEX = Object.fromEntries(FUNNEL.map(([e], i) => [e, i]));

function groupTable(journeys, keyOf, limit = 10) {
  const map = new Map();
  for (const j of journeys) {
    const k = keyOf(j);
    const key = typeof k === 'string' ? k : JSON.stringify(k);
    const row = map.get(key) || { key: typeof k === 'string' ? k : k.key, ...(typeof k === 'string' ? {} : k.extra), requests: 0, approved: 0, completed: 0 };
    row.requests += 1;
    if (j.approved) row.approved += 1;
    if (j.completed) row.completed += 1;
    map.set(key, row);
  }
  const rows = [...map.values()].map((r) => ({ ...r, conversionRate: pct(r.completed, r.requests) }));
  rows.sort((a, b) => b.requests - a.requests || a.key.localeCompare(b.key));
  if (rows.length <= limit) return rows;
  const head = rows.slice(0, limit);
  const tail = rows.slice(limit).reduce((o, r) => ({ ...o, requests: o.requests + r.requests, approved: o.approved + r.approved, completed: o.completed + r.completed }), { key: 'other', requests: 0, approved: 0, completed: 0 });
  return [...head, { ...tail, conversionRate: pct(tail.completed, tail.requests) }];
}

/**
 * @param rows journey_events rows (journey_id, event, occurred_at, channel, package, device, detail)
 * @param opts { from, to, now, observationDays, payments }
 *   payments (optional): payment_authorizations rows reduced to
 *   { journey_id, status, amount_cents, captured_amount_cents }: the
 *   authoritative source for outstanding holds and gross payments collected.
 */
export function computeJourneyMetrics(rows, { from, to, now = new Date(), observationDays = 7, payments = null }) {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const nowMs = now.getTime();
  const obsMs = observationDays * DAY_MS;

  const byJourney = new Map();
  for (const r of rows) {
    if (!r?.journey_id || !Number.isFinite(t(r))) continue;
    if (!byJourney.has(r.journey_id)) byJourney.set(r.journey_id, []);
    byJourney.get(r.journey_id).push(r);
  }

  // ---- One fact sheet per cohort quote ----
  const cohort = [];
  for (const [id, events] of byJourney) {
    events.sort((a, b) => t(a) - t(b));
    const first = {};
    for (const e of events) if (!first[e.event]) first[e.event] = e;
    const submitted = first.quote_submitted;
    if (!submitted || t(submitted) < fromMs || t(submitted) >= toMs) continue;
    const firstOf = (pred) => events.find(pred) || null;
    const cardViewed = Object.fromEntries(PACKAGES.map((p) => [p, firstOf((e) => e.event === 'package_card_viewed' && e.package === p)]));
    const approved = first.pricing_approved || null;
    const goldOnly = approved?.detail?.gold_only === true;
    const selection = first.package_selected || null;
    // Booking channel: the selection's channel when known; otherwise the first
    // booking-page opening with a known channel (before the selection). Missing
    // sources are unknown, never assumed to be email.
    let furthest = -1;
    for (const e of events) if (e.event in STAGE_INDEX) furthest = Math.max(furthest, STAGE_INDEX[e.event]);
    // Reaching any booking step means the booking page was opened, even if that row is missing.
    const openedBooking = furthest >= STAGE_INDEX.booking_opened;
    const firstBookingStep = events.find((e) => STAGE_INDEX[e.event] >= STAGE_INDEX.booking_opened) || null;
    let channel = null;
    if (openedBooking) {
      if (selection && (selection.channel === 'web' || selection.channel === 'email')) channel = selection.channel;
      else {
        const cutoff = selection ? t(selection) : Infinity;
        const opened = events.find((e) => e.event === 'booking_opened' && (e.channel === 'web' || e.channel === 'email') && t(e) <= cutoff);
        channel = opened ? opened.channel : 'unknown';
      }
    }
    const completedEvent = first.booking_completed || first.payment_authorized || null;
    cohort.push({
      id, events, first, submittedMs: t(submitted), approved, goldOnly,
      eligible: approved ? (goldOnly ? ['gold'] : ['silver', 'gold']) : [],
      review: Boolean(first.pricing_review) && !approved,
      viewedOnWebsite: Boolean(first.prices_viewed || first.price_summary_viewed || cardViewed.silver || cardViewed.gold),
      summaryViewed: Boolean(first.price_summary_viewed),
      cardViewed,
      channel,
      selectedPackage: selection?.package || null,
      completed: Boolean(completedEvent),
      completedPackage: first.payment_authorized?.package || first.booking_completed?.package || selection?.package || null,
      canceled: Boolean(first.booking_canceled),
      furthest,
      firstBookingStep,
      device: submitted.device || 'unknown',
      attribution: attributionOf(submitted.detail || {}),
      landing: submitted.detail?.landing_path || '(unknown)',
      campaign: submitted.detail?.utm_campaign || null,
    });
  }
  const requests = cohort.length;
  const count = (pred) => cohort.filter(pred).length;
  const approvedCount = count((j) => j.approved);

  // ---- Combined funnel by progression ----
  let prev = null;
  const funnel = FUNNEL.map(([event, label], i) => {
    const c = count((j) => j.furthest >= i);
    const row = { event, label, count: c, ofRequests: pct(c, requests), ofPrevious: prev == null ? null : pct(c, prev), dropOff: prev == null ? null : prev - c };
    prev = c;
    return row;
  });

  // ---- Channels (each quote in exactly one bucket; no double counting) ----
  const bucketOf = (j) => {
    if (!j.channel) return null;
    if (j.channel === 'web') return 'website';
    if (j.channel === 'email') return j.viewedOnWebsite ? 'email_after_website_view' : 'email_only';
    return 'unknown';
  };
  const CHANNEL_LABELS = {
    website: 'Website (booked from the confirmation screen)',
    email_only: 'Email only (no website price view)',
    email_after_website_view: 'Email, after viewing prices on the website',
    unknown: 'Unknown source',
  };
  const channelRows = Object.entries(CHANNEL_LABELS).map(([key, label]) => {
    const js = cohort.filter((j) => bucketOf(j) === key);
    const opened = js.length;
    const selected = js.filter((j) => j.selectedPackage || j.furthest >= STAGE_INDEX.package_selected).length;
    const completed = js.filter((j) => j.completed).length;
    return { key, label, bookingOpened: opened, packageSelected: selected, bookingCompleted: completed, conversionOfOpened: pct(completed, opened) };
  });
  const combinedOpened = count((j) => j.channel);
  const combined = {
    bookingOpened: combinedOpened,
    packageSelected: count((j) => j.channel && (j.selectedPackage || j.furthest >= STAGE_INDEX.package_selected)),
    bookingCompleted: count((j) => j.channel && j.completed),
  };
  combined.conversionOfOpened = pct(combined.bookingCompleted, combined.bookingOpened);
  const websiteViewed = cohort.filter((j) => j.approved && j.viewedOnWebsite);
  const websiteExposure = {
    approved: approvedCount,
    viewedOnWebsite: websiteViewed.length,
    viewRate: pct(websiteViewed.length, approvedCount),
    bookedAfterWebsiteView: websiteViewed.filter((j) => j.completed).length,
    bookedViaWebsite: websiteViewed.filter((j) => j.completed && j.channel === 'web').length,
    bookedViaEmailAfterWebsiteView: websiteViewed.filter((j) => j.completed && j.channel === 'email').length,
    viewToBookRate: pct(websiteViewed.filter((j) => j.completed).length, websiteViewed.length),
  };

  // ---- Packages (ineligible packages excluded from denominators) ----
  const packages = Object.fromEntries(PACKAGES.map((p) => {
    const eligible = cohort.filter((j) => j.eligible.includes(p));
    const viewed = eligible.filter((j) => j.cardViewed[p]);
    const summary = eligible.filter((j) => j.summaryViewed);
    const anyExposure = eligible.filter((j) => j.cardViewed[p] || j.summaryViewed);
    const selected = eligible.filter((j) => j.selectedPackage === p);
    const completed = eligible.filter((j) => j.completed && j.completedPackage === p);
    const viewedThenBooked = viewed.filter((j) => j.completed && j.completedPackage === p);
    return [p, {
      eligibleQuotes: eligible.length,
      cardViewed: viewed.length,
      cardViewRate: pct(viewed.length, eligible.length),
      summaryViewed: summary.length,
      anyPriceExposure: anyExposure.length,
      exposureRate: pct(anyExposure.length, eligible.length),
      selected: selected.length,
      selectionRate: pct(selected.length, eligible.length),
      completed: completed.length,
      completionRate: pct(completed.length, eligible.length),
      viewToBookRate: pct(viewedThenBooked.length, viewed.length),
    }];
  }));
  const bothEligible = cohort.filter((j) => j.eligible.length === 2);
  const bothCards = bothEligible.filter((j) => j.cardViewed.silver && j.cardViewed.gold);
  const bothAny = bothEligible.filter((j) => j.summaryViewed || (j.cardViewed.silver && j.cardViewed.gold));
  const selectedAll = count((j) => j.selectedPackage);
  const packageSummary = {
    bothEligible: bothEligible.length,
    bothCardsViewed: bothCards.length,
    bothPricesSeen: bothAny.length,
    bothPricesSeenRate: pct(bothAny.length, bothEligible.length),
    goldOnlyQuotes: count((j) => j.approved && j.goldOnly),
    silverShareOfSelections: pct(packages.silver.selected, selectedAll),
    goldShareOfSelections: pct(packages.gold.selected, selectedAll),
  };

  // ---- Outcomes (exclusive; observation period applies) ----
  const outcome = (j) => {
    if (j.canceled) return 'canceled';
    if (j.completed) return 'booked';
    if (!j.approved) return j.review ? 'manual_review' : 'awaiting_pricing';
    const opened = j.firstBookingStep;
    const since = opened ? t(opened) : t(j.approved);
    if (nowMs - since < obsMs) return 'pending';
    return opened ? 'abandoned' : 'no_booking_activity';
  };
  const OUTCOME_LABELS = {
    booked: 'Booked (payment authorized)',
    pending: 'Pending: still within the observation period',
    abandoned: 'Confirmed abandonment: opened booking, did not book',
    no_booking_activity: 'Approved, never opened a booking page',
    manual_review: 'Manual review (no automatic approval)',
    awaiting_pricing: 'Awaiting pricing',
    canceled: 'Booked, then canceled',
  };
  const outcomeCounts = Object.fromEntries(Object.keys(OUTCOME_LABELS).map((k) => [k, 0]));
  for (const j of cohort) outcomeCounts[outcome(j)] += 1;
  const outcomes = Object.entries(OUTCOME_LABELS).map(([key, label]) => ({ key, label, count: outcomeCounts[key], ofRequests: pct(outcomeCounts[key], requests) }));
  const abandonmentEligible = outcomeCounts.abandoned + cohort.filter((j) => j.completed && !j.canceled && j.firstBookingStep && t(j.first.payment_authorized || j.first.booking_completed) - t(j.firstBookingStep) <= obsMs).length;

  // ---- Timing ----
  const seconds = (a, b) => (b - a) / 1000;
  const anyViewAt = (j) => {
    const ts = [j.first.prices_viewed, j.first.price_summary_viewed, j.cardViewed.silver, j.cardViewed.gold].filter(Boolean).map(t);
    return ts.length ? Math.min(...ts) : null;
  };
  const timing = {
    submissionToApproval: stats(cohort.filter((j) => j.approved).map((j) => seconds(j.submittedMs, t(j.approved)))),
    approvalToPricesViewed: stats(cohort.filter((j) => j.approved && anyViewAt(j) != null).map((j) => seconds(t(j.approved), anyViewAt(j)))),
    pricesViewedToPackageSelected: stats(cohort.filter((j) => anyViewAt(j) != null && j.first.package_selected).map((j) => seconds(anyViewAt(j), t(j.first.package_selected)))),
    pricesViewedToBookingCompleted: stats(cohort.filter((j) => anyViewAt(j) != null && j.completed).map((j) => seconds(anyViewAt(j), t(j.first.payment_authorized || j.first.booking_completed)))),
  };

  // ---- Departure while waiting (not abandonment) ----
  const departures = Object.fromEntries(WAIT_BUCKETS.map((b) => [b, { left: 0, returnedToScreen: 0, laterOpenedBooking: 0, booked: 0 }]));
  let departedWhileWaiting = 0;
  for (const j of cohort) {
    const dep = j.events.find((e) => (e.event === 'page_left' || e.event === 'screen_closed') && e.detail?.state === 'in_progress');
    if (!dep) continue;
    departedWhileWaiting += 1;
    const bucket = WAIT_BUCKETS.includes(dep.detail?.wait_bucket) ? dep.detail.wait_bucket : '10m+';
    departures[bucket].left += 1;
    if (j.events.some((e) => e.event === 'page_returned' && t(e) >= t(dep))) departures[bucket].returnedToScreen += 1;
    if (j.events.some((e) => e.event === 'booking_opened' && t(e) >= t(dep))) departures[bucket].laterOpenedBooking += 1;
    if (j.completed) departures[bucket].booked += 1;
  }
  const returning = {
    departedThenReturnedToScreen: count((j) => j.events.some((e) => e.event === 'page_returned')),
    departedThenBookedFromEmail: count((j) => j.channel === 'email' && j.completed && j.events.some((e) => (e.event === 'page_left' || e.event === 'screen_closed') && e.detail?.state === 'in_progress')),
  };

  // ---- Money (authoritative payment records when provided) ----
  const ids = new Set(cohort.map((j) => j.id));
  let money;
  if (Array.isArray(payments)) {
    const mine = payments.filter((p) => ids.has(p.journey_id));
    const outstanding = mine.filter((p) => p.status === 'authorized' || p.status === 'capturing');
    const captured = mine.filter((p) => p.status === 'captured');
    money = {
      source: 'payment_records',
      outstandingHolds: outstanding.length,
      outstandingAuthorizedCents: outstanding.reduce((s, p) => s + (Number(p.amount_cents) || 0), 0),
      paymentsCaptured: captured.length,
      grossPaymentsCollectedCents: captured.reduce((s, p) => s + (Number(p.captured_amount_cents ?? p.amount_cents) || 0), 0),
    };
  } else {
    money = { source: 'unavailable', outstandingHolds: null, outstandingAuthorizedCents: null, paymentsCaptured: null, grossPaymentsCollectedCents: null };
  }
  const authorized = count((j) => j.first.payment_authorized || j.furthest >= STAGE_INDEX.payment_authorized);
  const captured = count((j) => j.furthest >= STAGE_INDEX.payment_captured);
  const checkoutStarted = count((j) => j.furthest >= STAGE_INDEX.checkout_started);

  // ---- Technical failures ----
  const inRange = rows.filter((r) => t(r) >= fromMs && t(r) < toMs);
  const rawCount = (event, pred = () => true) => inRange.filter((r) => r.event === event && pred(r)).length;
  const journeysWith = (event, pred = () => true) => count((j) => j.events.some((e) => e.event === event && pred(e)));
  const shown = count((j) => j.first.confirmation_shown);
  const checkoutFail = (e) => e.detail?.stage === 'checkout';
  const failures = {
    statusErrors: { events: rawCount('status_error'), journeys: journeysWith('status_error'), rateOfRequests: pct(journeysWith('status_error'), requests) },
    screenErrorsShown: { events: rawCount('error_shown'), journeys: journeysWith('error_shown'), rateOfScreens: pct(journeysWith('error_shown'), shown) },
    timeoutsShown: { journeys: journeysWith('timeout_shown'), rateOfScreens: pct(journeysWith('timeout_shown'), shown) },
    bookingApiErrors: { events: rawCount('booking_api_error'), journeys: journeysWith('booking_api_error') },
    checkoutPaymentFailures: { events: rawCount('payment_failed', checkoutFail), journeys: journeysWith('payment_failed', checkoutFail), rateOfCheckouts: pct(journeysWith('payment_failed', checkoutFail), checkoutStarted) },
    captureFailures: { events: rawCount('payment_failed', (r) => r.detail?.stage === 'capture'), journeys: journeysWith('payment_failed', (e) => e.detail?.stage === 'capture') },
  };

  const completed = count((j) => j.completed);
  return {
    range: { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), observationDays, generatedAt: new Date(nowMs).toISOString() },
    totals: {
      quoteRequests: requests,
      pricingApproved: approvedCount,
      manualReview: count((j) => j.review),
      confirmationShown: shown,
      pricesViewed: websiteViewed.length,
      approvedNotViewedOnWebsite: count((j) => j.approved && !j.viewedOnWebsite),
      packageSelected: selectedAll,
      bookingCompleted: completed,
      bookingCanceled: count((j) => j.canceled),
    },
    rates: {
      approvalRate: pct(approvedCount, requests),
      viewRateOfApproved: websiteExposure.viewRate,
      bookingConversionRate: pct(completed, requests),
      bookingConversionOfApproved: pct(completed, approvedCount),
      authorizationRate: pct(authorized, checkoutStarted),
      captureRate: pct(captured, authorized),
    },
    funnel,
    channels: { rows: channelRows, combined, websiteExposure },
    packages: { ...packages, summary: packageSummary },
    outcomes,
    payments: { checkoutStarted, authorized, captured, ...money },
    timing,
    departures: { departedWhileWaiting, byWaitInterval: WAIT_BUCKETS.map((b) => ({ interval: b, ...departures[b] })), returning },
    abandonment: { observationDays, eligible: abandonmentEligible, abandoned: outcomeCounts.abandoned, stillObserving: outcomeCounts.pending, abandonmentRate: pct(outcomeCounts.abandoned, abandonmentEligible) },
    devices: groupTable(cohort, (j) => j.device, 4),
    sources: groupTable(cohort, (j) => ({ key: `${j.attribution.source} / ${j.attribution.medium}`, extra: { source: j.attribution.source, medium: j.attribution.medium } })),
    campaigns: groupTable(cohort.filter((j) => j.campaign), (j) => String(j.campaign)),
    landingPages: groupTable(cohort, (j) => j.landing),
    failures,
  };
}

/** Parses ?from=&to=&observationDays= (dates as YYYY-MM-DD, `to` inclusive). */
export function parseMetricsQuery(query, now = new Date()) {
  const day = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? new Date(`${s}T00:00:00Z`) : null);
  const to = day(query.to) ? new Date(day(query.to).getTime() + DAY_MS) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + DAY_MS);
  const from = day(query.from) || new Date(to.getTime() - 30 * DAY_MS);
  const obs = Math.round(Number(query.observationDays));
  const observationDays = Number.isFinite(obs) && obs >= 1 && obs <= 60 ? obs : 7;
  if (!(from < to)) return { error: 'The start date must be before the end date.' };
  if (to.getTime() - from.getTime() > 366 * DAY_MS) return { error: 'Choose a range of at most one year.' };
  return { from, to, observationDays };
}
