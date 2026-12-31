import express from "express";
import { requireAuth, requireRole, requireOneOf, requireClient } from "../middleware/auth.js";
import { trackingLimiter } from "../middleware/rateLimit.js";
import supabase from "../supabaseClient.js";
import {
  sendNewBusinessInquiryAlert,
  sendBusinessInquiryConfirmationEmail,
} from "../notifications/adminAlerts.js";
import { resolveMaterialChangeReview } from "../utils/bookingDetails.js";
import { notifyShipmentStatusChange } from "../notifications/shipmentStatusNotifications.js";
import { generateStatusToken, confirmationPricesDisabled } from "../utils/quoteStatusToken.js";
import { recordJourneyEvent, sanitizeAttribution, deviceClass } from "../utils/journeyEvents.js";
import { isGoldOnlyDelivery } from "../utils/quoteEligibility.js";


const router = express.Router();

// Escapes ilike's wildcard metacharacters (%, _) in a value before it's
// used as the comparison target, not the pattern — case-insensitive
// EXACT matching, with none of ilike's wildcard-interpretation risk. Used
// instead of assuming existing customer_email values are already stored
// lowercase/normalized (unverified), which a plain .eq() would require.
// Must escape the backslash itself first, or a value already containing
// one would be double-escaped incorrectly.
export function escapeIlikeWildcards(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

// Is this account's email address verified, according to the auth server's
// own records (no estimates, no date cutoffs)?
//  - Email sign-up: Supabase actually sent a confirmation email
//    (confirmation_sent_at) and the address was confirmed afterwards
//    (email_confirmed_at). Accounts created while "Confirm email" was off
//    were auto-confirmed without any email being sent, so they have no
//    confirmation_sent_at and are NOT treated as verified.
//  - External sign-in providers (e.g. Google) that state the same address is
//    verified (identity_data.email_verified === true).
// Unverified accounts still see shipments linked to them; staff can link a
// shipment to an account after confirming the customer's identity.
export function hasVerifiedEmail(user) {
  const email = String(user?.email ?? "").trim().toLowerCase();
  if (!email) return false;
  const sentAt = Date.parse(user?.confirmation_sent_at || "");
  const confirmedAt = Date.parse(user?.email_confirmed_at || "");
  if (Number.isFinite(sentAt) && Number.isFinite(confirmedAt) && confirmedAt >= sentAt) return true;
  const identities = Array.isArray(user?.identities) ? user.identities : [];
  return identities.some(
    (i) =>
      i && i.provider && i.provider !== "email" &&
      i.identity_data?.email_verified === true &&
      String(i.identity_data?.email ?? "").trim().toLowerCase() === email
  );
}

// What the public tracking page may see: progress and route only. No name,
// email, phone, VIN, vehicle or internal ids (the page only shows these fields).
export function publicTrackingView(row, status, eta) {
  return {
    referenceId: row.reference_id,
    pickupCity: row.pickup_city,
    pickupState: row.pickup_state,
    deliveryCity: row.delivery_city,
    deliveryState: row.delivery_state,
    status,
    eta: eta ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const ALLOWED_STATUSES = [
  "Request Submitted",
  "Quoted",
  "Pending Booking",
  "Preparing for Carrier Assignment",
  "Carrier Assigned",
  "In Transit",
  "Delivered",
  "Canceled",
  "Expired",
  "Submitted",
  "Driver Assigned",
  "Cancelled",
];

/**
 * Verifies a reCAPTCHA v3 token against Google's siteverify endpoint.
 * Returns { ok: true } or { ok: false, status, message } for the caller to relay.
 */
async function verifyRecaptcha(captchaToken, expectedAction) {
  if (!captchaToken) {
    return { ok: false, status: 400, message: "Captcha required" };
  }

  const secret = process.env.RECAPTCHA_SECRET_KEY;
  if (!secret) {
    console.error("Missing RECAPTCHA_SECRET_KEY");
    return { ok: false, status: 500, message: "Captcha not configured" };
  }

  const verifyRes = await fetch("https://www.google.com/recaptcha/api/siteverify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ secret, response: captchaToken }),
  });

  const captcha = await verifyRes.json();
  const score = typeof captcha.score === "number" ? captcha.score : 0;
  const action = typeof captcha.action === "string" ? captcha.action : "";

  if (!captcha.success || action !== expectedAction || score < 0.5) {
    return {
      ok: false,
      status: 403,
      message: "Captcha failed",
      details: { success: captcha.success, score, action, errors: captcha["error-codes"] },
    };
  }

  return { ok: true };
}


/* =========================================================
   QUOTES (PUBLIC + ADMIN)
   ========================================================= */

/**
 * PUBLIC: Create a quote (intake)
 * POST /api/quotes
 */
router.post("/quotes", async (req, res) => {
  try {
    const input = req.body;
    // 0) Verify reCAPTCHA token (v3)
    const captchaToken = input.captchaToken;
    if (!captchaToken) {
      return res.status(400).json({ message: "Captcha required" });
    }

    const secret = process.env.RECAPTCHA_SECRET_KEY;
    if (!secret) {
      console.error("Missing RECAPTCHA_SECRET_KEY");
      return res.status(500).json({ message: "Captcha not configured" });
    }

    const verifyRes = await fetch("https://www.google.com/recaptcha/api/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        secret,
        response: captchaToken,
        // remoteip: req.ip, // optional; can cause issues behind proxies if not configured
      }),
    });

    const captcha = await verifyRes.json();

    // Typical v3 response has: success, score, action, challenge_ts, hostname, error-codes
    const score = typeof captcha.score === "number" ? captcha.score : 0;
    const action = typeof captcha.action === "string" ? captcha.action : "";

    // Match the action you used in the frontend: "submit_quote"
    if (!captcha.success || action !== "submit_quote" || score < 0.5) {
      return res.status(403).json({
        message: "Captcha failed",
        // Optional for debugging; you can remove in production:
        details: { success: captcha.success, score, action, errors: captcha["error-codes"] },
      });
    }
    const payload = {
      first_name: input.firstName ?? null,
      last_name: input.lastName ?? null,
      customer_name: input.customerName ?? null, // optional if you still want it
      customer_email: input.customerEmail ?? null,
      customer_phone: input.customerPhone ?? null,

      pickup_city: input.pickupCity ?? null,
      pickup_state: input.pickupState ?? null,
      delivery_city: input.deliveryCity ?? null,
      delivery_state: input.deliveryState ?? null,

      vehicle_year: input.vehicleYear ?? null,
      vehicle_make: input.vehicleMake ?? null,
      vehicle_model: input.vehicleModel ?? null,
      vin: input.vin ?? null,

      running_condition: input.runningCondition ?? null,
      transport_type: input.transportType ?? null,

      pickup_window: input.preferredPickupWindow ?? null,
      vehicle_height_mod: input.vehicleHeightMod ?? null,

      notes: input.notes ?? null,
      quote_status: "New",
    };

    const { data, error } = await supabase
      .from("quotes")
      .insert(payload)
      .select("reference_id")
      .single();

    if (error) throw error;

    // The confirmation screen's status token (see routes/quoteStatusRouter.js).
    // Optional: if it can't be issued, the quote is still saved and the screen
    // falls back to "we'll email your quote".
    let statusToken = null;
    try {
      if (!confirmationPricesDisabled()) statusToken = generateStatusToken(data.reference_id);
    } catch (tokenErr) {
      console.error("Quote status token could not be issued:", tokenErr?.message || tokenErr);
    }

    // Journey analytics (never awaited, never fails the request). Attribution
    // is the browser's first-touch record, reduced to allow-listed fields.
    void recordJourneyEvent(data.reference_id, "quote_submitted", {
      device: deviceClass(req.get("user-agent")),
      detail: {
        ...sanitizeAttribution(input.attribution),
        transport_type: input.transportType,
        gold_only: isGoldOnlyDelivery(input.deliveryState),
      },
    });

    // Only what the quote forms use. The saved row (internal id, contact
    // details, pricing columns) is not echoed back to the browser.
    return res.status(201).json({
      referenceId: data.reference_id,
      statusToken,
    });
  } catch (err) {
    console.error("Quote creation error:", err);
    return res.status(500).json({ message: "Server error creating quote" });
  }
});

/* =========================================================
   BUSINESS (B2B) INQUIRIES (PUBLIC + ADMIN)
   ========================================================= */

/**
 * PUBLIC: Create a business/commercial transport inquiry
 * POST /api/business-inquiries
 */
router.post("/business-inquiries", async (req, res) => {
  try {
    const input = req.body || {};

    const captchaCheck = await verifyRecaptcha(input.captchaToken, "submit_business_inquiry");
    if (!captchaCheck.ok) {
      return res.status(captchaCheck.status).json({
        message: captchaCheck.message,
        details: captchaCheck.details,
      });
    }

    if (!input.firstName || !input.lastName || !input.businessName || !input.email || !input.phone) {
      return res.status(400).json({ message: "Missing required fields" });
    }

    const payload = {
      first_name: input.firstName,
      last_name: input.lastName,
      business_name: input.businessName,
      job_title: input.jobTitle || null,
      email: input.email,
      phone: input.phone,

      business_type: input.businessType || null,
      transport_need: input.transportNeed || null,
      estimated_volume: input.estimatedVolume || null,

      pickup_city_state: input.pickupCityState || null,
      delivery_city_state: input.deliveryCityState || null,
      additional_details: input.additionalDetails || null,

      utm_source: input.utmSource || null,
      utm_medium: input.utmMedium || null,
      utm_campaign: input.utmCampaign || null,
      qr_campaign: input.qrCampaign || null,

      status: "New",
    };

    const { data, error } = await supabase
      .from("business_inquiries")
      .insert(payload)
      .select("*")
      .single();

    if (error) throw error;

    const alertResult = await sendNewBusinessInquiryAlert({
      firstName: input.firstName,
      lastName: input.lastName,
      businessName: input.businessName,
      jobTitle: input.jobTitle,
      email: input.email,
      phone: input.phone,
      businessType: input.businessType,
      transportNeed: input.transportNeed,
      estimatedVolume: input.estimatedVolume,
      pickupCityState: input.pickupCityState,
      deliveryCityState: input.deliveryCityState,
      additionalDetails: input.additionalDetails,
    });

    if (alertResult?.success === false) {
      console.error("Business inquiry admin alert failed:", alertResult.error || alertResult.err);
    }

    const confirmationResult = await sendBusinessInquiryConfirmationEmail({
      firstName: input.firstName,
      businessName: input.businessName,
      email: input.email,
      businessType: input.businessType,
      transportNeed: input.transportNeed,
      estimatedVolume: input.estimatedVolume,
      pickupCityState: input.pickupCityState,
      deliveryCityState: input.deliveryCityState,
    });

    if (confirmationResult?.success === false) {
      console.error(
        "Business inquiry customer confirmation failed:",
        confirmationResult.error || confirmationResult.err
      );
    }

    return res.status(201).json({ id: data.id });
  } catch (err) {
    console.error("Business inquiry creation error:", err);
    return res.status(500).json({ message: "Server error creating business inquiry" });
  }
});

/**
 * ADMIN/EMPLOYEE: List business inquiries
 * GET /api/business-inquiries
 */
router.get(
  "/business-inquiries",
  requireAuth,
  requireOneOf(["admin", "employee"]),
  async (_req, res) => {
    try {
      const { data, error } = await supabase
        .from("business_inquiries")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) throw error;

      return res.json(data ?? []);
    } catch (err) {
      console.error("List business inquiries error:", err);
      return res.status(500).json({ message: "Server error listing business inquiries" });
    }
  }
);

/**
 * ADMIN/EMPLOYEE: Convert a quote into a shipment
 * POST /api/shipments/from-quote
 * Body: { quoteId, userId? }
 */
router.post(
  "/shipments/from-quote",
  requireAuth,
  requireOneOf(["admin", "employee"]),
  async (req, res) => {
    try {
      const { quoteId } = req.body || {};
      // Optional customer account to link (sent by the admin screens). Was
      // previously read without being defined, which made every conversion
      // end in a 500 after the shipment had already been created.
      const rawUserId = req.body?.userId;
      const userId =
        typeof rawUserId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawUserId)
          ? rawUserId
          : null;
      if (!quoteId) {
        return res.status(400).json({ message: "quoteId is required" });
      }

      // 1) Convert via DB function (atomic)
      const { data: shipmentId, error: rpcErr } = await supabase.rpc(
        "convert_quote_to_shipment",
        { p_quote_id: quoteId }
      );

      if (rpcErr) throw rpcErr;
      if (!shipmentId) {
        return res.status(500).json({ message: "Conversion did not return a shipment id" });
      }

      // 2) Fetch shipment
      const { data: shipment, error: fetchErr } = await supabase
        .from("shipments")
        .select("*")
        .eq("id", shipmentId)
        .single();

      if (fetchErr) throw fetchErr;
      let shipmentRow = shipment;
      // (An automatic link-by-email step was removed here: it could attach a
      // shipment to an account whose email was never verified. Customers see
      // unlinked shipments for their verified email via /my-shipments, and
      // staff can link an account explicitly below.)

      // If userId is provided, attach it to the shipment (best effort)
      if (userId) {
        // Never move a shipment that is already linked to an account.
        const { data: updated, error: updErr } = await supabase
          .from("shipments")
          .update({ user_id: userId, updated_at: new Date().toISOString() })
          .is("user_id", null)
          .eq("id", shipmentId)
          .select("*")
          .single();

        if (!updErr && updated) {
          shipmentRow = updated;
        }
      }

      // 3) Respond in the same style your frontend expects
      return res.status(201).json({
        id: shipmentRow.id,
        referenceId: shipmentRow.reference_id,
        ...shipmentRow,
      });

    } catch (err) {
      console.error("Convert quote → shipment error:", err);
      return res.status(500).json({ message: "Server error converting quote to shipment" });
    }
  }
);

/**
 * PUBLIC: Track shipment by reference + email
 * GET /api/track?referenceId=RA-100000&email=test@example.com
 */
router.get("/track", trackingLimiter, async (req, res) => {
  try {
    const { referenceId, email } = req.query;
    if (!referenceId || !email) {
      return res.status(400).json({ message: "referenceId and email are required" });
    }

    // Exact, case-insensitive email match. LIKE wildcards (% and _) in the
    // submitted email are escaped, so "%" can never match someone else's
    // shipment.
    const exactEmail = escapeIlikeWildcards(String(email).trim().toLowerCase());
    const { data, error } = await supabase
      .from("shipments")
      .select("*")
      .eq("reference_id", referenceId)
      .ilike("customer_email", exactEmail)
      .maybeSingle();

    if (error) throw error;

    if (data) {
      return res.json(publicTrackingView(data, data.status, data.eta));
    }

    // Not booked yet — no shipment exists under this reference. Fall back
    // to the quote itself, which carries the same reference_id (unique on
    // both tables) from creation through booking. This never calls
    // convert_quote_to_shipment — that remains a deliberate, staff-
    // triggered action, completely decoupled from read-only tracking.
    // Same response shape as the shipment branch above; fields with no
    // quote-side equivalent (eta, userId — shipment-only concepts) are
    // simply null, and `status` is returned exactly as stored (including
    // null), same as the shipment branch — the frontend's existing
    // normalizeStatus() already treats a null/unrecognized status as
    // "Request Submitted", so no new default is introduced here.
    // Case-insensitive EXACT match on the value, not a pattern — the
    // value's own wildcard metacharacters (%, _) are escaped first, so
    // an email containing either can never match more broadly than
    // intended. Doesn't assume existing customer_email rows are already
    // stored lowercase (unverified), which a plain .eq() would require;
    // this works correctly regardless. The existing shipments-side
    // lookup above is left exactly as it was — unchanged, out of this
    // task's scope — this fix applies only to the new quote fallback.
    const normalizedEmail = escapeIlikeWildcards(String(email).trim().toLowerCase());
    const { data: quote, error: quoteErr } = await supabase
      .from("quotes")
      .select("*")
      .eq("reference_id", referenceId)
      .ilike("customer_email", normalizedEmail)
      .maybeSingle();

    if (quoteErr) throw quoteErr;
    if (!quote) return res.status(404).json({ message: "Shipment not found" });

    return res.json(publicTrackingView(quote, quote.website_tracking_status, null));

  } catch (err) {
    console.error("Track shipment error:", err);
    return res.status(500).json({ message: "Server error tracking shipment" });
  }
});


/**
 * CLIENT: Get shipments for logged-in client
 * GET /api/my-shipments
 */
router.get(
  "/my-shipments",
  requireAuth,
  requireClient,
  async (req, res) => {
    const rid = Math.random().toString(16).slice(2, 8);
    console.log(`[my-shipments ${rid}] START`);

    try {
      const userId = req.user?.id;
      const email = String(req.user?.email ?? "").trim().toLowerCase();

      console.log(`[my-shipments ${rid}] identity`, { userId, email });

      if (!userId && !email) {
        console.log(`[my-shipments ${rid}] missing identity -> 401`);
        return res.status(401).json({ message: "Missing user identity" });
      }

      // Ownership:
      //  1. shipments linked to this account (user_id), and
      //  2. shipments NOT linked to any account whose customer email is exactly
      //     this account's email, only if the account's email is verified.
      // A shipment linked to another account is never returned by email.
      // Exact match: case-insensitive, LIKE wildcards escaped; no filter
      // strings are built from user data.
      const emailVerified = hasVerifiedEmail(req.user);
      const queries = [];
      if (userId) {
        queries.push(supabase.from("shipments").select("*").eq("user_id", userId));
      }
      if (email && emailVerified) {
        queries.push(
          supabase.from("shipments").select("*").is("user_id", null).ilike("customer_email", escapeIlikeWildcards(email))
        );
      }
      if (queries.length === 0) {
        return res.json([]);
      }
      const results = await Promise.all(queries);
      const failed = results.find((r) => r.error);
      const byId = new Map();
      for (const r of results) for (const row of r.data ?? []) byId.set(row.id, row);
      const data = [...byId.values()].sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
      const error = failed ? failed.error : null;

      console.log(`[my-shipments ${rid}] supabase returned`, {
        error: !!error,
        rows: (data ?? []).length,
      });

      if (error) throw error;

      // ...your existing mapping...
      return res.json(
        (data ?? []).map((s) => ({
          id: s.id,
          referenceId: s.reference_id,
          customerName: s.customer_name,
          customerEmail: s.customer_email,
          customerPhone: s.customer_phone,
          pickupCity: s.pickup_city,
          pickupState: s.pickup_state,
          deliveryCity: s.delivery_city,
          deliveryState: s.delivery_state,
          vehicleYear: s.vehicle_year,
          vehicleMake: s.vehicle_make,
          vehicleModel: s.vehicle_model,
          vin: s.vin,
          runningCondition: s.running_condition,
          transportType: s.transport_type,
          status: s.status,
          eta: s.eta,
          userId: s.user_id,
          createdAt: s.created_at,
          updatedAt: s.updated_at,
        }))
      );
    } catch (err) {
      console.error(`[my-shipments] ERROR`, err);
      return res.status(500).json({ message: "Server error loading shipments" });
    } finally {
      console.log(`[my-shipments ${rid}] END`);
    }
  }
);


/**
 * ADMIN/EMPLOYEE: List all shipments
 * GET /api/shipments
 */
router.get(
  "/shipments",
  requireAuth,
  requireOneOf(["admin", "employee"]),
  async (req, res) => {
    try {
      const { data, error } = await supabase
        .from("shipments")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) throw error;

      return res.json(
        (data ?? []).map((s) => ({
          id: s.id,
          referenceId: s.reference_id,

          customerName: s.customer_name,
          customerEmail: s.customer_email,
          customerPhone: s.customer_phone,

          pickupCity: s.pickup_city,
          pickupState: s.pickup_state,
          deliveryCity: s.delivery_city,
          deliveryState: s.delivery_state,

          vehicleYear: s.vehicle_year,
          vehicleMake: s.vehicle_make,
          vehicleModel: s.vehicle_model,
          vin: s.vin,

          runningCondition: s.running_condition,
          transportType: s.transport_type,
          pickupWindow: s.pickup_window,
          vehicleHeightMod: s.vehicle_height_mod,

          notes: s.notes,
          status: s.status,
          eta: s.eta,

          userId: s.user_id,
          createdAt: s.created_at,
          updatedAt: s.updated_at,
        }))
      );
    } catch (err) {
      console.error("List shipments error:", err);
      return res.status(500).json({ message: "Server error listing shipments" });
    }
  }
);

/**
 * ADMIN/EMPLOYEE: Update shipment status
 * PATCH /api/shipments/:id/status
 */
function mapShipmentRow(data) {
  return {
    id: data.id,
    referenceId: data.reference_id,

    customerName: data.customer_name,
    customerEmail: data.customer_email,
    customerPhone: data.customer_phone,

    pickupCity: data.pickup_city,
    pickupState: data.pickup_state,
    deliveryCity: data.delivery_city,
    deliveryState: data.delivery_state,

    vehicleYear: data.vehicle_year,
    vehicleMake: data.vehicle_make,
    vehicleModel: data.vehicle_model,
    vin: data.vin,

    runningCondition: data.running_condition,
    transportType: data.transport_type,
    pickupWindow: data.pickup_window,
    vehicleHeightMod: data.vehicle_height_mod,

    notes: data.notes,
    status: data.status,
    eta: data.eta,

    userId: data.user_id,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
  };
}

router.patch(
  "/shipments/:id/status",
  requireAuth,
  requireOneOf(["admin", "employee"]),
  async (req, res) => {
    try {
      const { id } = req.params;
      const { status } = req.body;

      if (!ALLOWED_STATUSES.includes(status)) {
        return res.status(400).json({
          message: `Invalid status. Allowed: ${ALLOWED_STATUSES.join(", ")}`,
        });
      }

      // update_shipment_status (SQL function) does the write and the
      // change-detection atomically, using IS DISTINCT FROM — not
      // PostgREST's .neq() filter, which compiles to a plain SQL <>
      // and would never match when the stored status is NULL, wrongly
      // treating that as "no change" forever.
      const { data: rpcData, error: rpcErr } = await supabase.rpc("update_shipment_status", {
        p_id: id,
        p_status: status,
      });
      if (rpcErr) throw rpcErr;

      const outcome = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      if (!outcome || !outcome.applied) {
        return res.status(404).json({ message: "Shipment not found." });
      }

      const { data, error } = await supabase
        .from("shipments")
        .select("*")
        .eq("id", id)
        .single();
      if (error) throw error;

      if (outcome.status_changed) {
        // A real change — notify. Never blocks or retries the
        // already-successful write over a notification failure
        // (notifyShipmentStatusChange never throws).
        await notifyShipmentStatusChange({
          referenceId: data.reference_id,
          status: data.status,
          customerEmail: data.customer_email,
          customerName: data.customer_name,
        });
      }

      return res.json(mapShipmentRow(data));
    } catch (err) {
      console.error("Update status error:", err);
      return res.status(500).json({ message: "Server error updating status" });
    }
  }
);
/**
 * ADMIN/EMPLOYEE: List all quotes
 * GET /api/quotes
 */
router.get(
  "/quotes",
  requireAuth,
  requireOneOf(["admin", "employee"]),
  async (req, res) => {
    try {
      const { data, error } = await supabase
        .from("quotes")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) throw error;

      return res.json(
        (data ?? []).map((q) => ({
          ...q,
          referenceId: q.reference_id,
        }))
      );
    } catch (err) {
      console.error("List quotes error:", err);
      return res.status(500).json({ message: "Server error listing quotes" });
    }
  }
);

/**
 * ADMIN/EMPLOYEE: Clear a booking package selection so the customer can
 * pick again. "First confirmed selection wins" means once a package is
 * recorded there is no customer-facing way to change it — this is the
 * authorized override for staff.
 * DELETE /api/admin/booking-selections/:referenceId
 */
router.delete(
  "/admin/booking-selections/:referenceId",
  requireAuth,
  requireOneOf(["admin", "employee"]),
  async (req, res) => {
    try {
      const referenceId = String(req.params.referenceId || "").trim().toUpperCase();
      if (!/^RA-\d{5,12}$/i.test(referenceId)) {
        return res.status(400).json({ message: "Invalid reference id." });
      }

      const { data, error } = await supabase
        .from("booking_selections")
        .delete()
        .eq("reference_id", referenceId)
        .select("reference_id, package")
        .maybeSingle();

      if (error) throw error;
      if (!data) return res.status(404).json({ message: "No booking selection found for that reference." });

      return res.json({ ok: true, cleared: data });
    } catch (err) {
      console.error("Reset booking selection error:", err);
      return res.status(500).json({ message: "Server error resetting booking selection" });
    }
  }
);

/**
 * ADMIN OR EMPLOYEE: Resolve a material-change review flag on a guided
 * booking's details (staff handling routine reviews). Calls resolve_material_change_review(), which locks the row,
 * verifies expectedRevision still matches the row's current revision (the
 * admin must be approving the exact state they reviewed, not whatever the
 * row happens to be now — a stale approval is rejected, not silently
 * applied), then atomically approves every material field currently on
 * the row and writes a booking_audit_log entry in the same transaction.
 * This does NOT clear pending_customer_confirmation — that requires the
 * customer's own confirm_booking_revision() call. The approving staff member's
 * user id is recorded as approved_by and on the review_resolved audit entry.
 * Employees may resolve reviews; this grants nothing else (payment capture,
 * refunds, pricing and user management are unchanged).
 * POST /api/admin/booking-details/:referenceId/resolve-review
 * Body: { expectedRevision: number }
 */
router.post(
  "/admin/booking-details/:referenceId/resolve-review",
  requireAuth,
  requireOneOf(["admin", "employee"]),
  async (req, res) => {
    try {
      const referenceId = String(req.params.referenceId || "").trim().toUpperCase();
      if (!/^RA-\d{5,12}$/i.test(referenceId)) {
        return res.status(400).json({ message: "Invalid reference id." });
      }

      const expectedRevision = Number(req.body?.expectedRevision);
      if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
        return res.status(400).json({ message: "A valid expectedRevision is required." });
      }

      const outcome = await resolveMaterialChangeReview(referenceId, req.user?.id || null, expectedRevision);
      if (!outcome.resolved) {
        if (outcome.reason === "stale_revision") {
          return res.status(409).json({
            message: "This booking has changed since you reviewed it. Please reload and review the latest details before approving.",
            currentRevision: outcome.currentRevision,
          });
        }
        if (outcome.reason === "not_found") {
          return res.status(404).json({ message: "No booking details found for that reference." });
        }
        return res.status(409).json({ message: "This booking is not currently awaiting review." });
      }

      return res.json({ ok: true, status: outcome.status, approvedBy: req.user?.email || req.user?.id || null });
    } catch (err) {
      console.error("Resolve booking-details review error:", err);
      return res.status(500).json({ message: "Server error resolving review." });
    }
  }
);

/**
 * ADMIN/EMPLOYEE: Full booking view by reference, for the admin dashboard's
 * Booking Details section — quote, selected package, and booking details
 * in one response, so the dashboard doesn't need direct Supabase access.
 * Audit history is included for admin and employee staff, who handle booking
 * reviews and need to see what changed and who approved each revision.
 * GET /api/admin/bookings/:referenceId
 */
router.get(
  "/admin/bookings/:referenceId",
  requireAuth,
  requireOneOf(["admin", "employee"]),
  async (req, res) => {
    try {
      const referenceId = String(req.params.referenceId || "").trim().toUpperCase();
      if (!/^RA-\d{5,12}$/i.test(referenceId)) {
        return res.status(400).json({ message: "Invalid reference id." });
      }

      const { data: quote, error: quoteErr } = await supabase
        .from("quotes")
        .select("*")
        .eq("reference_id", referenceId)
        .maybeSingle();
      if (quoteErr) throw quoteErr;
      if (!quote) return res.status(404).json({ message: "No quote found for that reference." });

      const { data: selection, error: selectionErr } = await supabase
        .from("booking_selections")
        .select("package, created_at")
        .eq("reference_id", referenceId)
        .maybeSingle();
      if (selectionErr) throw selectionErr;

      const { data: details, error: detailsErr } = await supabase
        .from("booking_details")
        .select("*")
        .eq("reference_id", referenceId)
        .maybeSingle();
      if (detailsErr) throw detailsErr;

      // Latest payment authorization, for staff handling a cancellation or refund (refunds and the
      // broker cancellation fee are calculated manually).
      const { data: authorization, error: authErr } = await supabase
        .from("payment_authorizations")
        .select("status, package, amount_cents, authorized_at, captured_amount_cents, captured_at")
        .eq("reference_id", referenceId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (authErr) throw authErr;

      // Audit history for staff who handle reviews (admin and employee): what changed, and who
      // approved each revision. performed_by_email is looked up for display; best effort.
      const { data: log, error: logErr } = await supabase
        .from("booking_audit_log")
        .select("action, performed_by, performed_at, details")
        .eq("reference_id", referenceId)
        .order("performed_at", { ascending: false });
      if (logErr) throw logErr;
      const emails = new Map();
      for (const id of new Set((log || []).map((e) => e.performed_by).filter(Boolean))) {
        try {
          const { data: u } = await supabase.auth.admin.getUserById(id);
          emails.set(id, u?.user?.email || null);
        } catch {
          emails.set(id, null);
        }
      }
      const auditLog = (log || []).map((e) => ({ ...e, performed_by_email: e.performed_by ? emails.get(e.performed_by) ?? null : null }));

      return res.json({ quote, selection: selection || null, details: details || null, authorization: authorization || null, auditLog });
    } catch (err) {
      console.error("Admin booking lookup error:", err);
      return res.status(500).json({ message: "Server error retrieving booking." });
    }
  }
);

// ---------------------------------------------------------------------------
// Staff-only replacements for the admin screens' former direct table access.
// The browser no longer reads or writes quotes/shipments; these endpoints do,
// with the server key, after checking the caller is admin or employee.
// ---------------------------------------------------------------------------

// Statuses shown on the admin dashboard's "Live Shipments" card (unchanged).
export const LIVE_SHIPMENT_STATUSES = [
  "Request Submitted",
  "Submitted",
  "Quoted",
  "Pending Booking",
  "Preparing for Carrier Assignment",
  "Carrier Assigned",
  "Driver Assigned",
  "In Transit",
];

router.get(
  "/admin/live-shipments",
  requireAuth,
  requireOneOf(["admin", "employee"]),
  async (_req, res) => {
    try {
      const { data, error } = await supabase
        .from("shipments")
        .select(
          "id, referenceId:reference_id, pickup_city, pickup_state, delivery_city, delivery_state, vehicle_year, vehicle_make, vehicle_model, status, updated_at, created_at"
        )
        .in("status", LIVE_SHIPMENT_STATUSES)
        .order("updated_at", { ascending: false, nullsFirst: false })
        .limit(5);
      if (error) throw error;
      return res.json(data ?? []);
    } catch (err) {
      console.error("live-shipments error:", err);
      return res.status(500).json({ message: "Failed to load live shipments" });
    }
  }
);

// The only quote-status values staff can set from the Quotes/Shipments pages.
export const QUOTE_STATUS_ACTIONS = {
  converted: "Converted",
  closed_not_converted: "Closed - Not Converted",
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.patch(
  "/admin/quotes/:id/status",
  requireAuth,
  requireOneOf(["admin", "employee"]),
  async (req, res) => {
    const { id } = req.params;
    const next = QUOTE_STATUS_ACTIONS[req.body?.status];
    if (!UUID_RE.test(String(id))) return res.status(400).json({ error: "Invalid quote id." });
    if (!next) return res.status(400).json({ error: "Unsupported quote status." });
    try {
      const { data, error } = await supabase
        .from("quotes")
        .update({ quote_status: next })
        .eq("id", id)
        .select("id, quote_status")
        .maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: "Quote not found." });
      return res.json({ id: data.id, quoteStatus: data.quote_status });
    } catch (err) {
      console.error("quote status update error:", err);
      return res.status(500).json({ error: "Failed to update quote status." });
    }
  }
);

// Staff link an unlinked shipment to a customer account (after confirming the
// customer's identity), e.g. for legacy accounts whose email was never
// verified. Never moves a shipment that is already linked.
router.post(
  "/admin/shipments/:id/link-account",
  requireAuth,
  requireOneOf(["admin", "employee"]),
  async (req, res) => {
    const id = String(req.params.id ?? "");
    const userId = req.body?.userId;
    if (!/^(\d{1,18}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(id)) {
      return res.status(400).json({ error: "Invalid shipment id." });
    }
    if (typeof userId !== "string" || !UUID_RE.test(userId)) {
      return res.status(400).json({ error: "Invalid account id." });
    }
    try {
      const { data: updated, error } = await supabase
        .from("shipments")
        .update({ user_id: userId, updated_at: new Date().toISOString() })
        .eq("id", /^\d+$/.test(id) ? Number(id) : id)
        .is("user_id", null)
        .select("id, reference_id, user_id")
        .maybeSingle();
      if (error) throw error;
      if (!updated) {
        return res.status(409).json({ error: "Shipment not found or already linked to an account." });
      }
      console.log(`[link-account] shipment ${updated.id} linked to ${userId} by ${req.user?.id}`);
      return res.json({ id: updated.id, referenceId: updated.reference_id, userId: updated.user_id });
    } catch (err) {
      console.error("link-account error:", err);
      return res.status(500).json({ error: "Failed to link shipment." });
    }
  }
);

export default router;
