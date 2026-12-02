// server/notifications/emailLayout.js
//
// Shared light layout for customer emails, matching the website's identity:
// warm off-white background, white card, navy text, Road America red accents.
// Email-safe: table layout, inline styles, explicit background and text colours,
// and a text-only header (no dependency on images loading).

export const EMAIL_COLORS = {
  cream: "#faf7f2",
  card: "#ffffff",
  ink: "#172b3d",
  muted: "#4f5d6a",
  red: "#c9362b",
  panel: "#f3f5f7",
  border: "#e3e8ea",
};

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Paragraph in the main body (16px, navy). */
export function emailParagraph(html, { marginBottom = 16, color = EMAIL_COLORS.ink, size = 16 } = {}) {
  return `<p style="margin:0 0 ${marginBottom}px;font-family:${FONT};font-size:${size}px;line-height:1.6;color:${color};">${html}</p>`;
}

/** Light gray detail panel wrapping the given inner HTML. */
export function emailPanel(innerHtml) {
  return `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${EMAIL_COLORS.panel}" style="width:100%;margin:8px 0 24px;background-color:${EMAIL_COLORS.panel};border:1px solid ${EMAIL_COLORS.border};border-radius:10px;">
                <tr>
                  <td style="padding:18px 20px;background-color:${EMAIL_COLORS.panel};color:${EMAIL_COLORS.ink};font-family:${FONT};">
                    ${innerHtml}
                  </td>
                </tr>
              </table>`;
}

/** Label/value rows for a detail panel. */
export function emailDetailRows(rows) {
  return `
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
                      ${rows
                        .map(
                          ([label, value]) => `<tr>
                        <td valign="top" style="padding:5px 12px 5px 0;width:40%;font-family:${FONT};font-size:15px;line-height:1.5;color:${EMAIL_COLORS.muted};">${label}</td>
                        <td valign="top" style="padding:5px 0;font-family:${FONT};font-size:15px;line-height:1.5;font-weight:600;color:${EMAIL_COLORS.ink};">${value}</td>
                      </tr>`
                        )
                        .join("\n                      ")}
                    </table>`;
}

/** Primary (red) button; bgcolor on the cell keeps it visible where CSS is limited. */
export function emailButton(href, label) {
  return `
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:8px auto 24px;">
                <tr>
                  <td align="center" bgcolor="${EMAIL_COLORS.red}" style="border-radius:999px;background-color:${EMAIL_COLORS.red};">
                    <a href="${href}" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:999px;">${label}</a>
                  </td>
                </tr>
              </table>`;
}

/** Full email document: off-white background, white card, text-only header and footer. */
export function renderCustomerEmail({ title, bodyHtml, footerHtml }) {
  const c = EMAIL_COLORS;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <meta name="supported-color-schemes" content="light">
    <title>${title}</title>
  </head>
  <body style="margin:0;padding:0;background-color:${c.cream};">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${c.cream}" style="width:100%;background-color:${c.cream};">
      <tr>
        <td align="center" style="padding:24px 12px;background-color:${c.cream};">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${c.card}" style="width:100%;max-width:600px;background-color:${c.card};border:1px solid ${c.border};border-radius:14px;">
            <tr>
              <td height="6" bgcolor="${c.red}" style="height:6px;line-height:6px;font-size:0;background-color:${c.red};border-radius:14px 14px 0 0;">&nbsp;</td>
            </tr>
            <tr>
              <td style="padding:26px 28px 18px;background-color:${c.card};border-bottom:1px solid ${c.border};">
                <p style="margin:0;font-family:${FONT};font-size:22px;line-height:1.3;font-weight:800;color:${c.ink};">Road America Auto Transport</p>
                <p style="margin:6px 0 0;font-family:${FONT};font-size:15px;line-height:1.5;color:${c.red};font-weight:600;">Car shipping. Less stress. More peace of mind.</p>
              </td>
            </tr>
            <tr>
              <td style="padding:28px 28px 8px;background-color:${c.card};color:${c.ink};font-family:${FONT};">
                ${bodyHtml}
              </td>
            </tr>
            <tr>
              <td style="padding:18px 28px 24px;background-color:${c.card};border-top:1px solid ${c.border};font-family:${FONT};font-size:13px;line-height:1.6;color:${c.muted};">
                ${footerHtml}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
