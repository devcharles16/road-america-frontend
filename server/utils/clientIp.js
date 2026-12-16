// Client identity for rate limiting, based only on information we can trust.
//
// Direct API requests (tracking, notifications): req.ip, which Express derives
// from X-Forwarded-For using the "trust proxy" setting. The number of proxy
// hops in front of the backend is configured with TRUST_PROXY_HOPS (default
// 1) and must match the real hosting setup; /api/request-diagnostics helps
// measure it without revealing any address.
//
// Booking requests (/book/*) arrive through Netlify's proxy, so req.ip is a
// Netlify address shared by many visitors. Netlify's visitor-address header
// (x-nf-client-connection-ip) is used ONLY when the request also carries a
// valid Netlify proxy signature (X-NF-Sign, an HS256 JWT signed with the
// shared secret NETLIFY_PROXY_SIGNING_SECRET, configured on both Netlify and
// Render). Without a valid signature the header is ignored, because anyone
// calling the backend directly could set it.
import crypto from "node:crypto";

const b64urlDecode = (s) => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");

/** Verify a Netlify signed-proxy JWT. Returns "valid" | "invalid" | "absent" | "not-configured". */
export function netlifySignatureStatus(req, env = process.env, now = Date.now()) {
  const secret = env.NETLIFY_PROXY_SIGNING_SECRET;
  if (!secret) return "not-configured";
  const token = req.headers?.["x-nf-sign"];
  if (typeof token !== "string" || !token) return "absent";
  const parts = token.split(".");
  if (parts.length !== 3) return "invalid";
  try {
    const header = JSON.parse(b64urlDecode(parts[0]).toString("utf8"));
    if (header.alg !== "HS256") return "invalid";
    const expected = crypto.createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest();
    const given = b64urlDecode(parts[2]);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return "invalid";
    const claims = JSON.parse(b64urlDecode(parts[1]).toString("utf8"));
    if (typeof claims.exp === "number" && claims.exp * 1000 < now) return "invalid";
    return "valid";
  } catch {
    return "invalid";
  }
}

export function directClientKey(req) {
  return `ip:${req.ip || req.socket?.remoteAddress || "unknown"}`;
}

export function bookingClientKey(req, env = process.env) {
  const nf = req.headers?.["x-nf-client-connection-ip"];
  if (typeof nf === "string" && nf.trim() && netlifySignatureStatus(req, env) === "valid") {
    return `nf:${nf.trim()}`;
  }
  return directClientKey(req);
}

export function trustProxyHops(env = process.env) {
  const n = Number(env.TRUST_PROXY_HOPS);
  return Number.isInteger(n) && n >= 0 && n <= 10 ? n : 1;
}

// Salted, per-process fingerprint: lets someone compare whether two of their
// own requests look like the same client, without revealing any address.
const SALT = crypto.randomBytes(16);
export function fingerprint(value) {
  if (!value) return null;
  return crypto.createHmac("sha256", SALT).update(String(value)).digest("hex").slice(0, 12);
}

// Diagnostics are off unless explicitly enabled (REQUEST_DIAGNOSTICS_ENABLED=true).
// When off, the endpoints answer 404 before any authentication work.
export function diagnosticsEnabled(req, res, next) {
  if (String(process.env.REQUEST_DIAGNOSTICS_ENABLED || "").toLowerCase() !== "true") return res.status(404).end();
  return next();
}

/** Address-free description of how this request reached the backend. */
export function requestDiagnostics(req, env = process.env) {
  const xff = String(req.headers?.["x-forwarded-for"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    trustProxyHops: trustProxyHops(env),
    clientFingerprint: fingerprint(req.ip),
    forwardedForEntries: xff.length,
    // Fingerprint of each X-Forwarded-For entry, left (client side) to right.
    forwardedForFingerprints: xff.map(fingerprint),
    socketFingerprint: fingerprint(req.socket?.remoteAddress),
    headersPresent: ["cf-connecting-ip", "true-client-ip", "x-real-ip", "x-nf-client-connection-ip", "x-nf-sign"].filter(
      (h) => req.headers?.[h] != null
    ),
    netlifySignature: netlifySignatureStatus(req, env),
    instance: env.RENDER_INSTANCE_ID || env.HOSTNAME || null,
  };
}
