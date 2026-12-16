// POST /api/notifications/new-quote
//
// Sends the staff alert and the customer's confirmation email right after a
// quote is saved (the quote forms call it once, after POST /api/quotes
// succeeds). It needs no login, so it is limited to that one legitimate use:
//  - the referenceId must belong to a saved quote;
//  - the email must be that quote's customer email (exact, case-insensitive);
//  - the quote must be recent (saved within the last 30 minutes);
//  - each quote's emails are sent at most once per server process.
// Without these checks anyone could make the site send branded email, with
// content they choose, to any address.
import express from "express";
import supabase from "../supabaseClient.js";
import { sendNewQuoteAlert, sendQuoteConfirmationEmail } from "../notifications/adminAlerts.js";

const router = express.Router();

export const NOTIFY_WINDOW_MS = 30 * 60 * 1000;
const REF_RE = /^[A-Za-z0-9-]{3,40}$/;
const sentRefs = new Set();
const MAX_REMEMBERED = 5000;

export function resetSentRefsForTests() {
  sentRefs.clear();
}

const normEmail = (v) => String(v ?? "").trim().toLowerCase();

router.post("/new-quote", async (req, res) => {
  try {
    const {
      firstName,
      lastName,
      email,
      phone,
      pickup,
      dropoff,
      vehicle: vehicleRaw,
      vehicleYear,
      vehicleMake,
      vehicleModel,
      runningCondition,
      vehicleHeightMod,
      transportType,
      preferredPickupWindow,
      referenceId,
    } = req.body || {};

    const ref = String(referenceId ?? "").trim();
    if (!REF_RE.test(ref) || !normEmail(email)) {
      return res.status(400).json({ error: "referenceId and email are required." });
    }

    const { data: quote, error } = await supabase
      .from("quotes")
      .select("reference_id, customer_email, created_at")
      .eq("reference_id", ref)
      .maybeSingle();
    if (error) throw error;

    // Same response for "no such quote" and "email doesn't match", so the
    // endpoint can't be used to test which email belongs to a reference.
    if (!quote || normEmail(quote.customer_email) !== normEmail(email)) {
      return res.status(404).json({ error: "Quote not found." });
    }
    const createdAt = Date.parse(quote.created_at);
    if (!Number.isFinite(createdAt) || Date.now() - createdAt > NOTIFY_WINDOW_MS) {
      return res.status(409).json({ error: "Notifications for this quote were already handled." });
    }
    if (sentRefs.has(ref)) {
      return res.json({ ok: true, alreadySent: true });
    }
    if (sentRefs.size >= MAX_REMEMBERED) sentRefs.clear();
    sentRefs.add(ref);

    const vehicleText =
      (vehicleRaw && String(vehicleRaw).trim()) ||
      [vehicleYear, vehicleMake, vehicleModel].filter(Boolean).join(" ").trim() ||
      "-";

    const adminResult = await sendNewQuoteAlert({
      firstName,
      lastName,
      email,
      phone,
      pickup,
      dropoff,
      vehicle: vehicleText,
      runningCondition,
      vehicleHeightMod,
      transportType,
      preferredPickupWindow,
      referenceId: ref,
    });

    const customerResult = await sendQuoteConfirmationEmail({
      firstName,
      lastName,
      // Always the quote's own stored address, never one supplied by the caller.
      email: quote.customer_email,
      pickup,
      dropoff,
      vehicle: vehicleText,
      runningCondition,
      vehicleHeightMod,
      transportType,
      preferredPickupWindow,
      referenceId: ref,
    });

    if (adminResult?.success === false) {
      console.error("Admin alert failed:", adminResult.error || adminResult.err);
    }
    if (customerResult?.success === false) {
      console.error("Customer confirmation failed:", customerResult.error || customerResult.err);
    }

    return res.json({ ok: true });
  } catch (err) {
    console.error("new-quote notification error:", err);
    return res.status(500).json({ error: "Failed to send quote notifications." });
  }
});

export default router;
