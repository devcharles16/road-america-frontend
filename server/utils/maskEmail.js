// Masks an email address for display to the customer who holds the booking
// link: enough to recognise their own address (or notice a typo), never the
// full address. "jordan.smith@gmail.com" -> "j•••h@gmail.com".
// Returns null for anything that is not a plausible address.
export function maskEmail(email) {
  const s = String(email ?? '').trim();
  const at = s.lastIndexOf('@');
  if (at < 1 || at === s.length - 1 || s.length > 254) return null;
  const local = s.slice(0, at);
  const domain = s.slice(at + 1).toLowerCase();
  if (!/^[^\s@]+\.[^\s@]+$/.test(domain) || /\s/.test(local)) return null;
  const masked = local.length <= 2 ? `${local[0]}•••` : `${local[0]}•••${local[local.length - 1]}`;
  return `${masked}@${domain}`;
}
