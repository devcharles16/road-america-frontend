import { sendEmail } from "../utils/email.js";
import { buildGreeting } from "../utils/emailGreeting.js";
import { renderCustomerEmail, emailParagraph, emailPanel, emailButton, EMAIL_COLORS } from "./emailLayout.js";

const STATUS_MESSAGES = {
  "Request Submitted": "Your transport request has been received and is now in our system.",
  Submitted: "Your transport request has been received and is now in our system.",
  Quoted: "Your transport quote is ready for review.",
  "Pending Booking": "Your shipment booking is pending confirmation.",
  "Preparing for Carrier Assignment": "We are preparing your vehicle shipment for carrier assignment.",
  "Carrier Assigned": "A professional carrier has been assigned to your vehicle.",
  "Driver Assigned": "A professional driver has been assigned to your vehicle.",
  "In Transit": "Your vehicle is currently in transit to its destination.",
  Delivered: "Your vehicle has been successfully delivered.",
  Canceled: "Your transport request has been canceled.",
  Cancelled: "Your transport request has been cancelled.",
  Expired: "Your transport request or quote has expired.",
};

export async function sendStatusUpdate(customerEmail, customerName, status, orderId, manageNotificationsUrl, customerFirstName) {
  const message =
    STATUS_MESSAGES[status] ||
    "There has been an update to your vehicle transport status.";

  const greeting = buildGreeting({ firstName: customerFirstName, customerName });

  const subject = `Your Transport Status: ${status}`;

  const trackUrl = `${process.env.FRONTEND_URL || "https://www.roadamericatransport.com"}/track?referenceId=${orderId}&email=${encodeURIComponent(customerEmail)}`;

  const html = renderCustomerEmail({
    title: subject,
    bodyHtml: `
              ${emailParagraph(greeting)}
              ${emailParagraph(message, { marginBottom: 20 })}
              ${emailPanel(`
                    <p style="margin:0 0 4px;font-size:14px;line-height:1.5;color:${EMAIL_COLORS.muted};">Order ID</p>
                    <p style="margin:0 0 14px;font-size:18px;line-height:1.4;font-weight:700;color:${EMAIL_COLORS.ink};">${orderId}</p>
                    <p style="margin:0;font-size:15px;line-height:1.5;color:${EMAIL_COLORS.muted};">Current Status:
                      <span style="display:inline-block;margin-left:6px;padding:4px 12px;border-radius:999px;background-color:#fbe9e7;border:1px solid #f1c4bf;color:${EMAIL_COLORS.red};font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;">${status}</span>
                    </p>`)}
              ${emailButton(trackUrl, "Track Your Shipment")}
              ${emailParagraph("You can reply directly to this email if you have any questions about your transport.")}
              ${emailParagraph(`Thank you for choosing <strong style="color:${EMAIL_COLORS.ink};">Road America Auto Transport</strong>.`, { marginBottom: 20 })}`,
    footerHtml: `<p style="margin:0;">This is an automated notification. If you did not request this update, please contact us.</p>
                ${manageNotificationsUrl ? `<p style="margin:8px 0 0;"><a href="${manageNotificationsUrl}" style="color:${EMAIL_COLORS.red};text-decoration:underline;">Manage shipment notifications</a></p>` : ""}`,
  });

  return await sendEmail({
    to: customerEmail,
    subject,
    html,
  });
}
