// server/notifications/adminAlerts.js
import { sendEmail } from "../utils/email.js";
import { renderCustomerEmail, emailParagraph, emailPanel, emailDetailRows, EMAIL_COLORS } from "./emailLayout.js";


function splitVehicle(vehicle = "") {
  if (!vehicle) return { year: "-", make: "-", model: "-" };

  const parts = vehicle.trim().split(/\s+/);

  const year =
    parts.length && /^\d{4}$/.test(parts[0]) ? parts.shift() : "-";

  const make = parts.length ? parts.shift() : "-";
  const model = parts.length ? parts.join(" ") : "-";

  return { year, make, model };
}
function formatPickupWindow(value) {
  switch (value) {
    case "asap_1_3":
      return "ASAP (1–3 days)";
    case "this_week":
      return "This week";
    case "next_1_2_weeks":
      return "Next 1–2 weeks";
    case "flexible":
      return "Flexible / No rush";
    default:
      return "-";
  }
}
function formatVehicleHeightMod(value) {
  switch (value) {
    case "stock":
      return "Stock (no lift or lowering)";
    case "lifted":
      return "Lifted";
    case "lowered":
      return "Lowered";
    case "not_sure":
      return "Not sure";
    default:
      return "-";
  }
}




export async function sendNewQuoteAlert(payload, { idempotencyKey } = {}) {
  const adminEmail = process.env.ADMIN_ALERT_EMAIL;

  const {
    firstName,
    lastName,
    email,
    phone,
    pickup,
    dropoff,
    vehicle: vehicleRaw,
    runningCondition,
    vehicleHeightMod,
    transportType,
    preferredPickupWindow,

    referenceId,
  } = payload;


  const { year, make, model } = splitVehicle(vehicleRaw);

  const subject = "🚗 New Transport Quote Request – Road America";

  const html = `
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <meta name="color-scheme" content="light" />
        <meta name="supported-color-schemes" content="light" />
      </head>
      <body style="margin:0; padding:0; background-color:#f4f4f5;">
        <div style="font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background-color:#f4f4f5; padding:20px;">
          <div style="max-width:600px; margin:0 auto; background-color:#ffffff; border:1px solid #e5e7eb; border-radius:8px; padding:20px;">
            <h2 style="margin-top:0; color:#111827;">New Quote Request</h2>
            <p style="color:#374151;">You just received a new quote request from the website.</p>

            <table style="border-collapse:collapse; font-size:14px; width:100%; background-color:#ffffff;">
              <tbody>
                ${referenceId ? `
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Ref ID:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${referenceId}</td>
                </tr>` : ""}
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">First Name:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${firstName || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Last Name:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${lastName || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Email:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${email || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Phone:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${phone || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Pickup:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${pickup || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Dropoff:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${dropoff || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Preferred Pickup Window:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${formatPickupWindow(preferredPickupWindow)}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Vehicle Year:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${year}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Make:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${make}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Model:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${model}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Running Condition:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${runningCondition || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Vehicle Height / Mods:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${formatVehicleHeightMod(vehicleHeightMod)}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Transport Type:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${transportType || "-"}</td>
                </tr>
              </tbody>
            </table>

            <p style="font-size:12px; color:#6b7280; margin-top:16px;">
              Work this email from your HubSpot Ticket
            </p>
          </div>
        </div>
      </body>
    </html>
  `;

  if (!adminEmail) {
    console.error("ADMIN_ALERT_EMAIL is not set.");
    return { success: false, error: "ADMIN_ALERT_EMAIL not configured" };
  }

  return await sendEmail({
    to: adminEmail,
    subject,
    html,
    idempotencyKey,
  });
}


// ✨ NEW: Customer-facing quote confirmation email
export async function sendQuoteConfirmationEmail(payload, { idempotencyKey } = {}) {
  const {
    firstName,
    lastName,
    email,
    pickup,
    dropoff,
    vehicle: vehicleRaw,
    runningCondition,
    vehicleHeightMod,

    transportType,
    preferredPickupWindow,

    referenceId,
  } = payload;

  const { year, make, model } = splitVehicle(vehicleRaw);

  if (!email) {
    return { success: false, error: "No customer email provided" };
  }

  const subject = "We’ve Received Your Transport Quote Request";

  const html = renderCustomerEmail({
    title: subject,
    bodyHtml: `
              ${emailParagraph(`Hi ${firstName || "there"},`)}
              ${emailParagraph(`Thank you for requesting a transport quote with <strong style="color:${EMAIL_COLORS.ink};">Road America Auto Transport</strong>.`)}
              ${emailParagraph("We’ve received your details. Your personalized quote will arrive by email, typically within minutes. Some requests need a little more time for our team to review.", { marginBottom: 20 })}
              ${emailPanel(`
                    ${referenceId ? `<p style="margin:0 0 12px;font-size:15px;line-height:1.5;color:${EMAIL_COLORS.ink};"><span style="color:${EMAIL_COLORS.muted};">Reference ID:</span> <strong style="color:${EMAIL_COLORS.red};">${referenceId}</strong></p>` : ""}
                    ${emailDetailRows([
                      ["Pickup:", pickup || "-"],
                      ["Dropoff:", dropoff || "-"],
                      ["Pickup Window:", formatPickupWindow(preferredPickupWindow)],
                      ["Year:", year],
                      ["Make:", make],
                      ["Model:", model],
                      ["Condition:", runningCondition || "-"],
                      ["Vehicle Height / Mods:", formatVehicleHeightMod(vehicleHeightMod)],
                      ["Transport Type:", `${transportType || "-"} transport`],
                    ])}`)}
              ${emailParagraph("If you need to update any details, just reply to this email and our team will be happy to assist.")}
              ${emailParagraph("We look forward to taking great care of your vehicle.")}
              ${emailParagraph(`Warm regards,<br/><strong style="color:${EMAIL_COLORS.ink};">Road America Auto Transport</strong>`, { marginBottom: 20 })}`,
    footerHtml: `<p style="margin:0;">This message was sent regarding your recent quote request with Road America Auto Transport.</p>`,
  });

  return await sendEmail({
    to: email,
    subject,
    html,
    idempotencyKey,
  });
}

export async function sendNewBusinessInquiryAlert(payload) {
  const adminEmail = process.env.ADMIN_ALERT_EMAIL;

  const {
    firstName,
    lastName,
    businessName,
    jobTitle,
    email,
    phone,
    businessType,
    transportNeed,
    estimatedVolume,
    pickupCityState,
    deliveryCityState,
    additionalDetails,
  } = payload;

  const subject = "🏢 New Business Transport Inquiry – Road America";

  const html = `
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <meta name="color-scheme" content="light" />
        <meta name="supported-color-schemes" content="light" />
      </head>
      <body style="margin:0; padding:0; background-color:#f4f4f5;">
        <div style="font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background-color:#f4f4f5; padding:20px;">
          <div style="max-width:600px; margin:0 auto; background-color:#ffffff; border:1px solid #e5e7eb; border-radius:8px; padding:20px;">
            <h2 style="margin-top:0; color:#111827;">New Business (B2B) Transport Inquiry</h2>
            <p style="color:#374151;">A commercial account submitted the Business Auto Transport inquiry form.</p>

            <table style="border-collapse:collapse; font-size:14px; width:100%; background-color:#ffffff;">
              <tbody>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Name:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${firstName || "-"} ${lastName || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Business:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${businessName || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Job Title:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${jobTitle || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Email:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${email || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Phone:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${phone || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Business Type:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${businessType || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Transport Need:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${transportNeed || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Estimated Volume:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${estimatedVolume || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Pickup:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${pickupCityState || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Delivery:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${deliveryCityState || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151; background-color:#ffffff;">Details:</td>
                  <td style="padding:4px 8px; color:#111827; background-color:#ffffff;">${additionalDetails || "-"}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </body>
    </html>
  `;

  if (!adminEmail) {
    console.error("ADMIN_ALERT_EMAIL is not set.");
    return { success: false, error: "ADMIN_ALERT_EMAIL not configured" };
  }

  return await sendEmail({
    to: adminEmail,
    subject,
    html,
  });
}


function escapeAlertHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Staff alert for a guided-booking-details submission that no longer matches
// what was quoted or last approved (pickup/delivery city, state or ZIP area,
// availability date, or special instructions — see upsert_booking_details()).
// Payment authorization stays blocked until an administrator approves the
// current details on the website admin dashboard (Admin → Bookings), the only
// place the hold can be released.
export async function sendRouteChangeReviewAlert({ referenceId, pickup, delivery }) {
  const adminEmail = process.env.ADMIN_ALERT_EMAIL;
  if (!adminEmail) {
    console.error("ADMIN_ALERT_EMAIL is not set.");
    return { success: false, error: "ADMIN_ALERT_EMAIL not configured" };
  }

  const ref = escapeAlertHtml(referenceId);
  const bookingsUrl = `${process.env.FRONTEND_URL || "https://www.roadamericatransport.com"}/admin/bookings`;
  pickup = escapeAlertHtml(pickup);
  delivery = escapeAlertHtml(delivery);
  const subject = `⚠️ Booking details need review — ${referenceId}`;
  const html = `
    <!doctype html>
    <html>
      <head><meta charset="utf-8" /></head>
      <body style="margin:0; padding:0; background-color:#f4f4f5;">
        <div style="font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background-color:#f4f4f5; padding:20px;">
          <div style="max-width:600px; margin:0 auto; background-color:#ffffff; border:1px solid #e5e7eb; border-radius:8px; padding:20px;">
            <h2 style="margin-top:0; color:#111827;">Booking details require review</h2>
            <p style="color:#374151;">
              The booking details submitted for <strong>${ref}</strong> no longer match what was
              quoted or last approved: the pickup or delivery city, state or ZIP area, the
              vehicle availability date, or the special instructions changed. Payment
              authorization is blocked until this is resolved.
            </p>
            <p style="color:#374151;">
              To resolve: an administrator opens
              <a href="${bookingsUrl}" style="color:#1d4ed8;">Admin → Bookings</a>, looks up
              <strong>${ref}</strong>, checks the audit history for the fields that changed, and
              either clicks <strong>Approve current details</strong> (the quoted price still
              applies) or contacts the customer. HubSpot and Central Dispatch cannot clear this hold.
            </p>
            <table style="border-collapse:collapse; font-size:14px; width:100%; background-color:#ffffff;">
              <tbody>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151;">New Pickup:</td>
                  <td style="padding:4px 8px; color:#111827;">${pickup || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 8px; font-weight:600; color:#374151;">New Delivery:</td>
                  <td style="padding:4px 8px; color:#111827;">${delivery || "-"}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </body>
    </html>
  `;

  return await sendEmail({ to: adminEmail, subject, html });
}


// Customer-facing confirmation for the B2B business inquiry form
export async function sendBusinessInquiryConfirmationEmail(payload) {
  const {
    firstName,
    businessName,
    email,
    businessType,
    transportNeed,
    estimatedVolume,
    pickupCityState,
    deliveryCityState,
  } = payload;

  if (!email) {
    return { success: false, error: "No customer email provided" };
  }

  const subject = "We've Received Your Business Transport Inquiry";

  const html = `
    <div style="font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background:#2b2b2b; padding:24px; color:#f5f5f5;">
      <div style="max-width:600px;margin:0 auto;border-radius:12px;overflow:hidden;border:1px solid rgba(255,255,255,0.08);background:linear-gradient(135deg,#303030,#383838);">

        <div style="padding:20px 24px;border-bottom:1px solid rgba(255,255,255,0.08);background:linear-gradient(to right,#8C0000,#2b0000);">
          <h1 style="margin:0;font-size:20px;letter-spacing:0.08em;text-transform:uppercase;color:#ffffff;">
            Road America Auto Transport
          </h1>
          <p style="margin:4px 0 0;font-size:12px;color:rgba(255,255,255,0.75);">
            Commercial &amp; Fleet Vehicle Logistics
          </p>
        </div>

        <div style="padding:24px;">
          <p style="font-size:15px;margin:0 0 16px;">Hi ${firstName || "there"},</p>

          <p style="font-size:14px;margin:0 0 14px;">
            Thank you for reaching out to <strong style="color:#ffffff;">Road America Auto Transport</strong>
            on behalf of <strong style="color:#ffffff;">${businessName || "your business"}</strong>.
          </p>

          <p style="font-size:14px;margin:0 0 18px;">
            A member of our commercial team is reviewing your request and will follow up with a custom logistics plan.
          </p>

          <div style="margin:18px 0;padding:14px 16px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);">
            <table style="border-collapse:collapse;font-size:13px;width:100%;color:#e5e5e5;">
              <tbody>
                <tr>
                  <td style="padding:4px 0;width:34%;color:#aaaaaa;">Business Type:</td>
                  <td style="padding:4px 0;">${businessType || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 0;width:34%;color:#aaaaaa;">Transport Need:</td>
                  <td style="padding:4px 0;">${transportNeed || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 0;width:34%;color:#aaaaaa;">Estimated Volume:</td>
                  <td style="padding:4px 0;">${estimatedVolume || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 0;width:34%;color:#aaaaaa;">Pickup:</td>
                  <td style="padding:4px 0;">${pickupCityState || "-"}</td>
                </tr>
                <tr>
                  <td style="padding:4px 0;width:34%;color:#aaaaaa;">Delivery:</td>
                  <td style="padding:4px 0;">${deliveryCityState || "-"}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <p style="font-size:13px;margin:0 0 14px;color:#d4d4d4;">
            If you need to update any details, just reply to this email and our team will be happy to assist.
          </p>

          <p style="font-size:13px;margin:0;color:#d4d4d4;">
            Warm regards,<br/>
            <span style="color:#ffffff;font-weight:600;">Road America Auto Transport</span>
          </p>
        </div>

        <div style="padding:14px 24px;border-top:1px solid rgba(255,255,255,0.08);font-size:11px;color:#8a8a8a;">
          <p style="margin:0;">
            This message was sent regarding your recent business transport inquiry with Road America Auto Transport.
          </p>
        </div>
      </div>
    </div>
  `;

  return await sendEmail({
    to: email,
    subject,
    html,
  });
}
