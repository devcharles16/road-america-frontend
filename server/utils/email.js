import { Resend } from "resend";
import dotenv from "dotenv";

dotenv.config();




// idempotencyKey (optional): Resend refuses a second send with the same key
// for 24 hours, so a retry can never deliver the same email twice.
export async function sendEmail({ to, subject, html, idempotencyKey }) {
  // Init lazily inside function so env vars are guaranteed to be loaded
  const resend = new Resend(process.env.RESEND_API_KEY);
  const defaultFrom = process.env.RESEND_FROM_EMAIL || "Road America Auto Transport <no-reply@roadamericatransport.com>";

  try {
    const { data, error } = await resend.emails.send(
      {
        from: defaultFrom,
        to,
        subject,
        html,
      },
      idempotencyKey ? { idempotencyKey } : undefined
    );

    if (error) {
      console.error("Resend email error:", error);
      return { success: false, error };
    }

    return { success: true, data };
  } catch (err) {
    console.error("Unexpected email error:", err);
    return { success: false, err };
  }
}
