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
  const trackingUrl = `${(process.env.FRONTEND_URL || "https://www.roadamericatransport.com").replace(/\/+$/, "")}/track?referenceId=${encodeURIComponent(referenceId || "")}`;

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
              ${referenceId ? emailParagraph(`You can <a href="${trackingUrl}" style="color:${EMAIL_COLORS.red};text-decoration:underline;">check the status of your request</a> using the email address you provided.`) : ""}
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

// Escaped, with the customer's line breaks kept readable.
function alertMultiline(value) {
  return escapeAlertHtml(value).replace(/\r\n|\r|\n/g, "<br>");
}

const REVIEW_CELL = "padding:6px 8px; border:1px solid #e5e7eb; vertical-align:top; color:#111827;";
const REVIEW_HEAD = "padding:6px 8px; border:1px solid #e5e7eb; text-align:left; background-color:#f9fafb; color:#374151;";

function reviewValueCell(v) {
  if (v == null) return `<td style="${REVIEW_CELL} color:#6b7280;"><em>Not previously submitted</em></td>`;
  if (String(v).trim() === "") return `<td style="${REVIEW_CELL} color:#6b7280;"><em>(blank)</em></td>`;
  return `<td style="${REVIEW_CELL}">${alertMultiline(v)}</td>`;
}

// Staff alert for a booking-details submission that put (or kept) a booking in review.
// Sent once per revision that enters review, and again for each later customer change while the
// review is still open, so staff always see the revision they are about to approve.
//   changes: rows from describeReviewChanges() (utils/bookingReviewChanges.js).
// Every customer-entered value is escaped.
export async function sendRouteChangeReviewAlert({
  referenceId,
  customerName,
  revision,
  updatedWhilePending = false,
  changes = [],
  previousInstructions = null,
  newInstructions = null,
}) {
  const adminEmail = process.env.ADMIN_ALERT_EMAIL;
  if (!adminEmail) {
    console.error("ADMIN_ALERT_EMAIL is not set.");
    return { success: false, error: "ADMIN_ALERT_EMAIL not configured" };
  }

  const ref = escapeAlertHtml(referenceId);
  const bookingUrl = `${process.env.FRONTEND_URL || "https://roadamericatransport.com"}/admin/bookings?ref=${encodeURIComponent(referenceId)}`;
  const subject = `Booking details need review — ${referenceId}`;

  const triggered = changes.filter((c) => c.triggered);
  const other = changes.filter((c) => !c.triggered);
  const row = (c) => `
                <tr>
                  <td style="${REVIEW_CELL} font-weight:600;">${escapeAlertHtml(c.label)}</td>
                  ${reviewValueCell(c.previous)}
                  ${reviewValueCell(c.submitted)}
                </tr>`;
  const table = (title, rows, note) => rows.length === 0 ? "" : `
            <h3 style="margin:20px 0 6px; font-size:15px; color:#111827;">${title}</h3>
            ${note ? `<p style="margin:0 0 8px; font-size:13px; color:#6b7280;">${note}</p>` : ""}
            <table style="border-collapse:collapse; font-size:14px; width:100%;">
              <thead>
                <tr>
                  <th style="${REVIEW_HEAD}">Field</th>
                  <th style="${REVIEW_HEAD}">Previous value</th>
                  <th style="${REVIEW_HEAD}">Newly submitted value</th>
                </tr>
              </thead>
              <tbody>${rows.map(row).join("")}
              </tbody>
            </table>`;

  const instructionsChanged = String(previousInstructions ?? "").trim() !== String(newInstructions ?? "").trim();
  const instructionsBlock = !instructionsChanged ? "" : `
            <h3 style="margin:20px 0 6px; font-size:15px; color:#111827;">Special instructions, in full</h3>
            <p style="margin:0 0 4px; font-size:13px; font-weight:600; color:#374151;">Previous</p>
            <div style="padding:10px; border:1px solid #e5e7eb; border-radius:6px; background-color:#f9fafb; color:#111827; font-size:14px; line-height:1.5;">${previousInstructions == null ? "<em>Not previously submitted</em>" : String(previousInstructions).trim() === "" ? "<em>(blank)</em>" : alertMultiline(previousInstructions)}</div>
            <p style="margin:12px 0 4px; font-size:13px; font-weight:600; color:#374151;">Newly submitted</p>
            <div style="padding:10px; border:1px solid #e5e7eb; border-radius:6px; background-color:#f9fafb; color:#111827; font-size:14px; line-height:1.5;">${String(newInstructions ?? "").trim() === "" ? "<em>(blank)</em>" : alertMultiline(newInstructions)}</div>`;

  const html = `
    <!doctype html>
    <html>
      <head><meta charset="utf-8" /></head>
      <body style="margin:0; padding:0; background-color:#f4f4f5;">
        <div style="font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background-color:#f4f4f5; padding:20px;">
          <div style="max-width:680px; margin:0 auto; background-color:#ffffff; border:1px solid #e5e7eb; border-radius:8px; padding:20px; color:#374151; font-size:14px; line-height:1.5;">
            <h2 style="margin-top:0; color:#111827;">Booking details need review</h2>
            <table style="border-collapse:collapse; font-size:14px; margin-bottom:12px;">
              <tbody>
                <tr><td style="padding:2px 12px 2px 0; font-weight:600;">Customer</td><td>${escapeAlertHtml(customerName || "Not on file")}</td></tr>
                <tr><td style="padding:2px 12px 2px 0; font-weight:600;">Quote reference</td><td>${ref}</td></tr>
                <tr><td style="padding:2px 12px 2px 0; font-weight:600;">Revision</td><td>${escapeAlertHtml(revision ?? "—")}</td></tr>
              </tbody>
            </table>
            <p style="margin:0 0 8px;">
              ${updatedWhilePending
                ? "The customer changed their booking details again while the booking was already waiting for review."
                : "The customer's booking details no longer match what was quoted or last approved, so the booking is on hold."}
              Payment authorization is blocked until the review is resolved.
            </p>
            <p style="margin:0 0 8px; padding:10px; background-color:#fffbeb; border:1px solid #fcd34d; border-radius:6px; color:#78350f;">
              This email shows revision ${escapeAlertHtml(revision ?? "—")}. The customer can still change their details.
              Always review the latest details in the admin console before approving.
            </p>
            ${table("Changes that triggered review", triggered, "These differ from the quoted or last-approved terms.")}
            ${table("Other changes in this submission", other, "Changed from the previous revision, but did not by themselves require review.")}
            ${instructionsBlock}

            <p style="margin:20px 0 8px;">
              <a href="${bookingUrl}" style="display:inline-block; padding:10px 16px; background-color:#b91c1c; color:#ffffff; text-decoration:none; border-radius:6px; font-weight:600;">Open ${ref} in the admin console</a>
            </p>

            <h3 style="margin:20px 0 6px; font-size:15px; color:#111827;">What to do</h3>
            <ol style="margin:0 0 12px; padding-left:20px;">
              <li>Open the booking and review the changes.</li>
              <li>Resolve routine detail changes yourself. Escalate pricing exceptions, or any commitment outside established policy, to Amilcar.</li>
              <li>When appropriate, select <strong>Approve current details</strong>, then <strong>OK</strong>.</li>
              <li>Check that the review shows as resolved and that the customer's existing booking link now offers payment authorization.</li>
              <li>Contact the customer during office hours (Monday–Friday, 9 a.m.–4:30 p.m. Eastern) and tell them to continue from their booking link.</li>
            </ol>

            <h3 style="margin:20px 0 6px; font-size:15px; color:#111827;">Important</h3>
            <ul style="margin:0; padding-left:20px;">
              <li>HubSpot and Central Dispatch cannot clear this hold. Only <strong>Approve current details</strong> in the admin console releases it.</li>
              <li>Approving the review does not authorize or charge a card, set Booking Confirmed, trigger dispatch, or confirm special requests with a carrier.</li>
              <li>Do not present an exact delivery date or a request to leave belongings in the vehicle as guaranteed until it has been confirmed.</li>
            </ul>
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
