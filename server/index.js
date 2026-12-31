console.log("🚀 SERVER BOOT — CORS v2026-01-07");
import express from "express";
import cors from "cors";
import dotenv from "dotenv";

import supabase from "./supabaseClient.js";
import { requireAuth, requireRole, requireOneOf } from "./middleware/auth.js";


import shipmentsRouter from "./routes/shipmentsRouter.js";
import bookingRouter from "./routes/bookingRouter.js";
import hubspotSyncRouter from "./routes/hubspotSyncRouter.js";
import notificationPreferencesRouter from "./routes/notificationPreferencesRouter.js";
import stripeWebhookRouter from "./routes/stripeWebhookRouter.js";
import blogRouter from "./routes/blogRouter.js";
import quoteNotificationsRouter from "./routes/quoteNotificationsRouter.js";
import bannerRouter from "./routes/bannerRouter.js";
import staffSopRouter from "./routes/staffSopRouter.js";
import { trustProxyHops, requestDiagnostics, diagnosticsEnabled } from "./utils/clientIp.js";
import { createRateLimiter } from "./middleware/rateLimit.js";
import { createSecurityMonitor } from "./security/securityMonitor.js";
import { createAuthorizationReconciler } from "./payments/authorizationReconciler.js";
import { createAuthorizationAlerts } from "./payments/authorizationAlerts.js";
import { createCorsOptions } from "./utils/corsOrigins.js";
import adminVisionProjectsRouter from "./routes/adminVisionProjectsRouter.js";
import quoteStatusRouter from "./routes/quoteStatusRouter.js";
import journeyRouter from "./routes/journeyRouter.js";
import adminJourneyMetricsRouter from "./routes/adminJourneyMetricsRouter.js";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 4000;

// If behind Render / proxies
// Number of proxies in front of the backend (TRUST_PROXY_HOPS, default 1).
// Must match the hosting setup so req.ip is the real visitor address; see
// GET /api/request-diagnostics.
app.set("trust proxy", trustProxyHops());

/** =========================================================
 * CORS (FIXED)
 * - You are using Authorization: Bearer <token>
 * - You are NOT using cookies, so credentials should be false
 * ========================================================= */
// Exact-match allow-list: local dev, both production origins, FRONTEND_URL, and the
// optional single CORS_PREVIEW_ORIGIN. See utils/corsOrigins.js.
const corsOptions = createCorsOptions(process.env);

// CORS must be BEFORE routes
app.use(cors(corsOptions));
// Handle all preflight requests
app.options(/.*/, cors(corsOptions));

// Stripe webhook: MUST be mounted before express.json() below. Signature
// verification needs the exact raw request body; express.json() would
// otherwise parse and consume it first, since app.use(express.json())
// applies to every path registered after it. The router itself defines
// express.raw() on its one route, so nothing else mounted here needs to
// change — this is the only ordering-sensitive line in this file.
app.use("/api/stripe", stripeWebhookRouter);

// Parse JSON
app.use(express.json());

// (Optional) Debug request origins while testing
app.use((req, _res, next) => {
  if (req.path.startsWith("/api/")) {
    console.log("[REQ]", req.method, req.path, "origin=", req.headers.origin);
  }
  next();
});

// Request diagnostics (used once to measure TRUST_PROXY_HOPS and verify the
// Netlify proxy signature). Administrators only, and OFF unless
// REQUEST_DIAGNOSTICS_ENABLED=true. Shows only salted fingerprints, never IPs.
const diagnosticsLimiter = createRateLimiter({ name: "diagnostics", windowMs: 10 * 60 * 1000, max: 60 });
app.get("/api/admin/request-diagnostics", diagnosticsEnabled, diagnosticsLimiter, requireAuth, requireRole("admin"), (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.json(requestDiagnostics(req));
});

// Health check
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", service: "road-america-email-api" });
});

// POST /api/notifications/status has been retired — it had no
// authentication at all (anyone could send an email to any address
// claiming to be a Road America status update) and was only ever
// called from the admin browser as a second, separate request after
// the status PATCH. Status-change notifications are now sent
// server-side, from within the write itself — see
// shipmentsRouter.js's PATCH /shipments/:id/status and
// hubspotSyncRouter.js's /hubspot-tracking-status, both calling
// notifyShipmentStatusChange (server/notifications/shipmentStatusNotifications.js).

// POST /api/notifications/new-quote (limited to a just-saved quote; see the router).
app.use("/api/notifications", quoteNotificationsRouter);

// POST /api/quote-status: the quote confirmation screen's read-only status
// check, authorized by the status token issued with the saved quote.
app.use("/api/quote-status", quoteStatusRouter);

// POST /api/journey/events: customer-journey analytics beacons from the
// confirmation screen (status-token authorized; always answers 204).
app.use("/api/journey", journeyRouter);

// Blog: public /api/blog routes and admin-only /api/admin/blog routes (incl. image upload).
app.use("/api", blogRouter);

// Site banner: staff-only updates (reads stay public, from the browser).
app.use("/api", bannerRouter);

// Staff SOP for the admin console: admin and employee accounts only.
app.use("/api", staffSopRouter);

// ---------- ADMIN USER MANAGEMENT ROUTES ----------
app.get("/api/admin/users", requireAuth, requireRole("admin"), async (_req, res) => {
  try {
    const { data, error } = await supabase
      .from("profiles")
      .select("id, email, role, full_name, created_at")
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Error fetching admin users:", error);
      return res.status(500).json({ error: "Failed to fetch users." });
    }

    return res.json(data || []);
  } catch (err) {
    console.error("Unexpected error in GET /api/admin/users:", err);
    return res.status(500).json({ error: "Unexpected error." });
  }
});

app.post("/api/admin/users", requireAuth, requireRole("admin"), async (req, res) => {
  const { email, password, role, fullName } = req.body || {};

  if (!email || !password || !role) {
    return res.status(400).json({ error: "email, password, and role are required." });
  }

  const allowedRoles = ["admin", "employee", "client"];
  if (!allowedRoles.includes(role)) {
    return res.status(400).json({ error: "Invalid role. Must be admin, employee, or client." });
  }

  try {
    const { data: created, error: createError } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName || null },
    });

    if (createError) {
      console.error("Error creating Supabase auth user:", createError);
      return res.status(500).json({ error: "Failed to create auth user." });
    }

    const user = created?.user;
    if (!user) return res.status(500).json({ error: "Auth user not returned from Supabase." });

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .insert({ id: user.id, email, role, full_name: fullName || null })
      .select("id, email, role, full_name, created_at")
      .single();

    if (profileError) {
      console.error("Error inserting profile row:", profileError);
      return res.status(500).json({ error: "User created, but failed to save profile." });
    }

    return res.status(201).json(profile);
  } catch (err) {
    console.error("Unexpected error in POST /api/admin/users:", err);
    return res.status(500).json({ error: "Unexpected error." });
  }
});
// Admin-only Vision & Projects (private business plan and project backlog).
app.use("/api/admin/vision-projects", requireAuth, requireRole("admin"), adminVisionProjectsRouter);
// Admin-only Customer Journey & Conversion report (aggregates only).
app.use("/api/admin/journey-metrics", requireAuth, requireRole("admin"), adminJourneyMetricsRouter);

app.use((req, _res, next) => {
  if (req.path.includes("my-shipments")) {
    console.log("📥 HIT", req.method, req.path, "origin=", req.headers.origin);
  }
  next();
});

// ✅ Mount your API routes (includes /api/my-shipments)
app.use("/api", shipmentsRouter);

// Booking review pages: GET /book/silver, GET /book/gold, plus their
// POST /book/api/lookup and /book/api/confirm endpoints.
app.use("/book", bookingRouter);

// Zapier -> HubSpot pricing sync: POST /api/integrations/hubspot-pricing
app.use("/api/integrations", hubspotSyncRouter);
app.use("/api", notificationPreferencesRouter);

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  // Hourly read-only security check with private email alerts (see
  // server/security/securityMonitor.js). GitHub "Scheduled checks" is the backup.
  createSecurityMonitor().start();
  // Hourly Stripe/Supabase/HubSpot authorization reconciliation (separate module; off unless
  // AUTHORIZATION_RECONCILIATION_MODE is observe or active). See payments/authorizationReconciler.js.
  // Internal staff alerts on its results (off unless AUTHORIZATION_ALERTS=on); see
  // payments/authorizationAlerts.js.
  const authorizationAlerts = createAuthorizationAlerts();
  authorizationAlerts.register();
  createAuthorizationReconciler({ onRunComplete: authorizationAlerts.processRun }).start();
});
