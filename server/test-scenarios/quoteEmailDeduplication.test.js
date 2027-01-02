import test, { mock } from "node:test";
import assert from "node:assert/strict";

let preferencesLookups = 0;
let notificationLinks = 0;
let preference = null;
let statusSends = [];
let receiptSends = [];

mock.module("../supabaseClient.js", {
  exports: {
    default: {
      from(table) {
        assert.equal(table, "customer_notification_preferences");
        preferencesLookups++;
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() { return { data: preference, error: null }; },
        };
      },
    },
  },
});
mock.module("../notifications/transportStatus.js", {
  exports: { sendStatusUpdate: async (...args) => { statusSends.push(args); return { success: true }; } },
});
mock.module("../utils/notificationPreferenceLinks.js", {
  exports: { generateNotificationPreferencesUrl: () => { notificationLinks++; return "https://example.invalid/preferences"; } },
});
mock.module("../utils/email.js", {
  exports: { sendEmail: async (args) => { receiptSends.push(args); return { success: true }; } },
});

const { notifyShipmentStatusChange } = await import("../notifications/shipmentStatusNotifications.js");
const { sendQuoteConfirmationEmail } = await import("../notifications/adminAlerts.js");

const contact = { referenceId: "TEST-123", customerEmail: "test@example.invalid", customerName: "Test Customer", customerFirstName: "Test" };
function reset() {
  preferencesLookups = 0;
  notificationLinks = 0;
  preference = null;
  statusSends = [];
  receiptSends = [];
}

test("quote-stage status notifications do not duplicate receipt or quote emails", async () => {
  reset();
  for (const status of ["Request Submitted", "Submitted", "Quoted"]) {
    await notifyShipmentStatusChange({ ...contact, status });
  }
  assert.equal(statusSends.length, 0);
  assert.equal(preferencesLookups, 0);
  assert.equal(notificationLinks, 0);
});

test("all existing subsequent milestones continue to send when enabled", async () => {
  reset();
  const statuses = ["Pending Booking", "Preparing for Carrier Assignment", "Carrier Assigned", "Driver Assigned", "In Transit", "Delivered", "Canceled", "Cancelled", "Expired"];
  for (const status of statuses) await notifyShipmentStatusChange({ ...contact, status });
  assert.deepEqual(statusSends.map(args => args[2]), statuses);
  assert.equal(preferencesLookups, statuses.length);
  assert.equal(notificationLinks, statuses.length);
  for (const args of statusSends) assert.deepEqual([args[0], args[3], args[4]], [contact.customerEmail, contact.referenceId, "https://example.invalid/preferences"]);
});

test("later milestone emails still respect customer opt-out", async () => {
  reset();
  preference = { shipment_status_emails_enabled: false };
  await notifyShipmentStatusChange({ ...contact, status: "In Transit" });
  assert.equal(preferencesLookups, 1);
  assert.equal(statusSends.length, 0);
  assert.equal(notificationLinks, 0);
});

test("dedicated quote receipt remains available and contains a tracking link without email in the URL", async () => {
  reset();
  const savedFrontendUrl = process.env.FRONTEND_URL;
  process.env.FRONTEND_URL = "https://example.invalid/";
  try {
    await sendQuoteConfirmationEmail({
      firstName: "Test", lastName: "Customer", email: contact.customerEmail,
      referenceId: contact.referenceId, pickup: "Chicago, IL", dropoff: "Miami, FL",
      vehicle: "2026 AUDI A5", transportType: "Open",
    }, { idempotencyKey: "receipt-test-key" });
  } finally {
    if (savedFrontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = savedFrontendUrl;
  }
  assert.equal(receiptSends.length, 1);
  assert.equal(receiptSends[0].subject, "We’ve Received Your Transport Quote Request");
  assert.equal(receiptSends[0].to, contact.customerEmail);
  assert.equal(receiptSends[0].idempotencyKey, "receipt-test-key");
  assert.match(receiptSends[0].html, /href="https:\/\/example\.invalid\/track\?referenceId=TEST-123"/);
  assert.doesNotMatch(receiptSends[0].html, /href="[^"]*email=/);
  assert.match(receiptSends[0].html, /Chicago, IL/);
  assert.match(receiptSends[0].html, /Miami, FL/);
});
