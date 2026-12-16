// Quote notifications: the staff alert and the customer's confirmation email
// sent right after a quote is saved.
//
// POST /api/notifications/new-quote   (public; called once by the quote forms)
//   Body: { referenceId, email }. Any other fields are ignored.
//   Works only for a saved quote whose customer email matches exactly and
//   which was saved in the last 30 minutes. Email content comes ONLY from the
//   saved quote, and the confirmation goes ONLY to the quote's stored email.
//   Each notification is sent at most once (see quoteNotificationLedger.js);
//   a failed one is retried on the next call.
//
// POST /api/notifications/retry/:referenceId   (admin or employee)
//   Re-sends any notification for that quote that failed or never went out.
//   Never re-sends one recorded as delivered. ?includeStuck=true also re-sends
//   ones whose outcome could not be recorded ("sending"); check the email
//   provider's log first. Every send uses a stable idempotency key, so the
//   provider refuses a true duplicate within 24 hours either way.
import express from "express";
import supabase from "../supabaseClient.js";
import { requireAuth, requireOneOf } from "../middleware/auth.js";
import { quoteNotificationLimiter } from "../middleware/rateLimit.js";
import { sendNewQuoteAlert, sendQuoteConfirmationEmail } from "../notifications/adminAlerts.js";
import { claimNotification, recordResult, idempotencyKeyFor } from "../notifications/quoteNotificationLedger.js";

const router = express.Router();

export const NOTIFY_WINDOW_MS = 30 * 60 * 1000;
const REF_RE = /^[A-Za-z0-9-]{3,40}$/;
const QUOTE_COLUMNS =
  "reference_id, first_name, last_name, customer_name, customer_email, customer_phone, pickup_city, pickup_state, delivery_city, delivery_state, vehicle_year, vehicle_make, vehicle_model, running_condition, transport_type, pickup_window, vehicle_height_mod, created_at";

const normEmail = (v) => String(v ?? "").trim().toLowerCase();
const place = (city, state) => [city, state].filter(Boolean).join(", ") || "-";

// Everything in the emails comes from the saved quote.
export function notificationContentFromQuote(q) {
  const vehicle = [q.vehicle_year, q.vehicle_make, q.vehicle_model].filter(Boolean).join(" ").trim() || "-";
  const base = {
    firstName: q.first_name ?? null,
    lastName: q.last_name ?? null,
    pickup: place(q.pickup_city, q.pickup_state),
    dropoff: place(q.delivery_city, q.delivery_state),
    vehicle,
    runningCondition: q.running_condition ?? null,
    vehicleHeightMod: q.vehicle_height_mod ?? null,
    transportType: q.transport_type ?? null,
    preferredPickupWindow: q.pickup_window ?? null,
    referenceId: q.reference_id,
  };
  return {
    admin: { ...base, email: q.customer_email, phone: q.customer_phone ?? null },
    customer: { ...base, email: q.customer_email },
  };
}

const SENDERS = {
  admin: (content, ref) => sendNewQuoteAlert(content.admin, { idempotencyKey: idempotencyKeyFor(ref, "admin") }),
  customer: (content, ref) => sendQuoteConfirmationEmail(content.customer, { idempotencyKey: idempotencyKeyFor(ref, "customer") }),
};

async function deliver(quote, { allowStuck = false } = {}) {
  const content = notificationContentFromQuote(quote);
  const results = {};
  for (const kind of ["admin", "customer"]) {
    if (kind === "customer" && !normEmail(quote.customer_email)) {
      results[kind] = "no-email";
      continue;
    }
    const claim = await claimNotification(quote.reference_id, kind, { allowStuck });
    if (!claim.claimed) {
      results[kind] =
        claim.status === "sent" ? "already-sent" : claim.status === "sending" ? "outcome-unknown-needs-staff" : "not-sent-retries-exhausted";
      continue;
    }
    let ok = false;
    let error = null;
    try {
      const r = await SENDERS[kind](content, quote.reference_id);
      ok = r?.success !== false;
      if (!ok) error = r?.error?.message || r?.error || r?.err || "send failed";
    } catch (err) {
      error = err?.message || String(err);
    }
    const recorded = await recordResult(quote.reference_id, kind, ok, error);
    if (!ok) console.error(`[quote-notifications] ${kind} email failed for ${quote.reference_id}:`, error);
    results[kind] = ok ? (recorded ? "sent" : "sent-not-recorded") : "failed";
  }
  return results;
}

async function loadQuote(ref) {
  const { data, error } = await supabase.from("quotes").select(QUOTE_COLUMNS).eq("reference_id", ref).maybeSingle();
  if (error) throw error;
  return data;
}

router.post("/new-quote", quoteNotificationLimiter, async (req, res) => {
  try {
    const ref = String(req.body?.referenceId ?? "").trim();
    const email = normEmail(req.body?.email);
    if (!REF_RE.test(ref) || !email) {
      return res.status(400).json({ error: "referenceId and email are required." });
    }
    const quote = await loadQuote(ref);
    // Same answer for "no such quote" and "email doesn't match", so this can't
    // be used to discover which email belongs to a reference.
    if (!quote || normEmail(quote.customer_email) !== email) {
      return res.status(404).json({ error: "Quote not found." });
    }
    const createdAt = Date.parse(quote.created_at);
    if (!Number.isFinite(createdAt) || Date.now() - createdAt > NOTIFY_WINDOW_MS) {
      return res.status(409).json({ error: "Notifications for this quote can no longer be requested here." });
    }
    const results = await deliver(quote);
    return res.json({ ok: true, results });
  } catch (err) {
    console.error("new-quote notification error:", err);
    return res.status(500).json({ error: "Failed to send quote notifications." });
  }
});

router.post("/retry/:referenceId", requireAuth, requireOneOf(["admin", "employee"]), async (req, res) => {
  try {
    const ref = String(req.params.referenceId ?? "").trim();
    if (!REF_RE.test(ref)) return res.status(400).json({ error: "Invalid reference." });
    const quote = await loadQuote(ref);
    if (!quote) return res.status(404).json({ error: "Quote not found." });
    const allowStuck = String(req.query?.includeStuck ?? "").toLowerCase() === "true";
    const results = await deliver(quote, { allowStuck });
    return res.json({ ok: true, results });
  } catch (err) {
    console.error("quote notification retry error:", err);
    return res.status(500).json({ error: "Failed to retry quote notifications." });
  }
});

export default router;
