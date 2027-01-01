// The customer's own contact details from their quote, for "I am the pickup /
// delivery contact" on the booking page.
//
// Privacy: anyone holding a booking link can open the booking page, so the
// page only ever receives a masked version ("Chris R.", "(•••) •••-0142").
// The full name and phone stay on the server, which fills them into the
// booking details itself when the customer chooses this option.
import { isValidPhone } from './bookingDetails.js';

const clean = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');

/** Full contact on file for a quote row, or null when it can't be used (no name or no valid U.S. phone). */
export function contactOnFile(row) {
  if (!row) return null;
  const name = clean([row.first_name, row.last_name].filter((v) => clean(v)).join(' ')) || clean(row.customer_name);
  const phone = clean(row.customer_phone);
  if (!name || name.length > 120 || !isValidPhone(phone)) return null;
  return { name, phone };
}

function phoneDigits(value) {
  let d = String(value ?? '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  return d;
}

/** "Chris R." from "Chris Rivera"; "Chris" when there is only one name. */
export function maskName(name) {
  const parts = clean(name).split(' ').filter(Boolean);
  if (!parts.length) return null;
  const first = parts[0];
  const lastInitial = parts.length > 1 ? ` ${parts[parts.length - 1][0].toUpperCase()}.` : '';
  return `${first}${lastInitial}`;
}

/** "(•••) •••-0142": the last four digits only. */
export function maskPhone(phone) {
  const d = phoneDigits(phone);
  return d.length === 10 ? `(•••) •••-${d.slice(6)}` : null;
}

/** What the booking page may show for the contact on file, or null. */
export function maskedContactOnFile(row) {
  const c = contactOnFile(row);
  return c ? { name: maskName(c.name), phone: maskPhone(c.phone) } : null;
}

/** True when a saved booking contact is the customer's own contact on file. */
export function isContactOnFile(row, name, phone) {
  const c = contactOnFile(row);
  if (!c || !name || !phone) return false;
  return clean(name).toLowerCase() === c.name.toLowerCase() && phoneDigits(phone) === phoneDigits(c.phone);
}
