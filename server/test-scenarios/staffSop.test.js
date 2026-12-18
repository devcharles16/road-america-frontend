// Staff SOP (Admin → Staff SOP): served only to admin and employee accounts, and the committed
// guide is safe to keep in a public repository. Real route; sign-in stubbed by role.
//
// Content rules (validateGuide below). Training material may show fictional references, example
// amounts and sanitized screenshots; it may not contain real customer data, credentials, scripts or
// outside resources:
//   - quote references only in the reserved training range RA-000000 to RA-000999;
//   - phone numbers only in the fictional 555-0100 to 555-0199 range;
//   - email addresses only at example.com/.org/.net or Road America's own domain;
//   - images only as embedded data:image (png, jpeg, webp, gif) with alt text starting
//     "Training example" (a sanitized screenshot is reviewed before it is committed);
//   - no scripts, event handlers, javascript: links, frames, forms, or external resources
//     (stylesheets, fonts, @import, url(...)); links only to roadamericatransport.com;
//   - no credential-like strings.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';

mock.module('../middleware/auth.js', { exports: {
  requireAuth: (req, res, next) => {
    const role = req.headers['x-test-role'];
    if (!role) return res.status(401).json({ error: 'Missing auth token' });
    req.user = { id: 'test-user' };
    req.userRole = role === 'none' ? null : role;
    return next();
  },
  requireOneOf: (roles) => (req, res, next) => (roles.includes(req.userRole) ? next() : res.status(403).json({ error: 'Forbidden' })),
} });

const { default: staffSopRouter } = await import('../routes/staffSopRouter.js');
const app = express();
app.use('/api', staffSopRouter);
const server = app.listen(0);
after(() => server.close());
const url = `http://127.0.0.1:${server.address().port}/api/admin/staff-sop`;
const get = (role) => fetch(url, { headers: role ? { 'x-test-role': role } : {} });
const SOP = fs.readFileSync(new URL('../content/staff-sop.html', import.meta.url), 'utf8');

const APPROVED_LINK_HOSTS = new Set(['roadamericatransport.com', 'www.roadamericatransport.com']);
const ALLOWED_EMAIL_DOMAIN = /@(example\.(com|org|net)|roadamericatransport\.com)$/i;

/** Returns a list of problems; empty means the guide is safe to commit. */
export function validateGuide(html) {
  const problems = [];
  // SVG namespace declarations are identifiers, not resources.
  const text = html.replace(/xmlns(:xlink)?="http:\/\/www\.w3\.org\/[^"]+"/g, '');
  const add = (rule, sample) => problems.push(`${rule}: ${String(sample).slice(0, 60)}`);

  for (const m of text.matchAll(/RA-\d{3,}/g)) {
    if (!/^RA-000\d{3}$/.test(m[0])) add('quote reference outside the training range', m[0]);
  }
  for (const m of text.matchAll(/\(?\b\d{3}\)?[ .-]?\d{3}[ .-]\d{4}\b/g)) {
    if (!/555[ .-]01\d\d$/.test(m[0])) add('non-fictional phone number', m[0]);
  }
  for (const m of text.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) {
    if (!ALLOWED_EMAIL_DOMAIN.test(m[0])) add('email address outside example/company domains', m[0]);
  }

  // Credentials.
  for (const re of [/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{8,}/, /\bwhsec_[A-Za-z0-9]{8,}/, /\bpat-na\d?-[0-9a-f-]{20,}/i,
    /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/, /Bearer\s+[A-Za-z0-9._-]{20,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /\b(password|passwd|secret|api[_-]?key|token)\s*[:=]\s*["']?[^\s"'<]{6,}/i]) {
    const m = text.match(re);
    if (m) add('credential-like string', m[0]);
  }

  // Active content.
  if (/<script\b/i.test(text)) add('script', '<script>');
  const handler = text.match(/<[^>]+\son[a-z]+\s*=/i);
  if (handler) add('inline event handler', handler[0]);
  if (/javascript:/i.test(text)) add('javascript: URL', 'javascript:');
  const embed = text.match(/<(iframe|object|embed|form|base|link|frame|frameset|applet)\b/i);
  if (embed) add('frame, form or linked resource', embed[0]);
  if (/<meta[^>]+http-equiv/i.test(text)) add('meta http-equiv', 'http-equiv');

  // External resources (anything the browser would fetch).
  if (/@import\b/i.test(text)) add('CSS @import', '@import');
  for (const m of text.matchAll(/url\(\s*["']?([^)"']+)/gi)) add('CSS url() resource', m[1]);
  for (const m of text.matchAll(/\b(?:src|srcset|poster|data|background|xlink:href)\s*=\s*["']([^"']*)/gi)) {
    if (!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(m[1])) add('resource that is not an embedded image', m[1]);
  }
  if (/<image\b/i.test(text)) add('SVG <image>', '<image>');

  // Images: only reviewed training screenshots.
  for (const m of text.matchAll(/<img\b[^>]*>/gi)) {
    const alt = m[0].match(/\balt\s*=\s*["']([^"']*)/i);
    if (!alt || !/^Training example\b/.test(alt[1])) add('image without a "Training example" alt label', m[0]);
  }
  // Other data: URIs (not images) are not allowed.
  for (const m of text.matchAll(/data:([a-z]+\/[a-z0-9.+-]+)/gi)) {
    if (!/^image\/(png|jpeg|webp|gif)$/i.test(m[1])) add('non-image data URI', m[0]);
  }

  // Links.
  for (const m of text.matchAll(/https?:\/\/([^/"'\s<)]+)/g)) {
    if (!APPROVED_LINK_HOSTS.has(m[1].toLowerCase())) add('link to an unapproved site', m[0]);
  }
  return problems;
}

test('only admin and employee accounts can load the SOP', async () => {
  assert.equal((await get(null)).status, 401, 'not signed in');
  assert.equal((await get('client')).status, 403, 'customer account');
  assert.equal((await get('none')).status, 403, 'account without a role');
  for (const role of ['employee', 'admin']) {
    const r = await get(role);
    assert.equal(r.status, 200, role);
    assert.match(r.headers.get('content-type'), /^text\/html/);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(r.headers.get('x-robots-tag'), /noindex/);
    assert.equal(await r.text(), SOP);
  }
});

test('the SOP is not a public static file', () => {
  assert.ok(!fs.existsSync(new URL('../public/staff-sop.html', import.meta.url)));
  assert.ok(!fs.existsSync(new URL('../../public/staff-sop.html', import.meta.url)));
});

test('committed guide passes the content rules', () => {
  assert.deepEqual(validateGuide(SOP), []);
});

test('content rules allow fictional training material', () => {
  const ok = `<p>Training example: RA-000123, $61.24 paid to Road America, call (555) 555-0142,
    write to pat@example.com or info@roadamericatransport.com.</p>
    <img alt="Training example: sanitized Booking Details screen" src="data:image/png;base64,iVBORw0KGgo=">
    <a href="https://roadamericatransport.com/admin/bookings">Admin → Bookings</a>`;
  assert.deepEqual(validateGuide(ok), []);
});

test('content rules block real-looking data, credentials, scripts and outside resources', () => {
  const blocked = {
    'real quote reference': '<p>RA-100500</p>',
    'real phone number': '<p>(561) 555-1234</p>',
    'personal email': '<p>someone@mailprovider.com</p>',
    credential: `<p>${['sk', 'live', 'abcdefgh12345678'].join('_')}</p>`, // built at runtime: not a real key
    'secret assignment': '<p>api_key = abcd1234efgh</p>',
    script: '<script>alert(1)</script>',
    'event handler': '<div onclick="x()">x</div>',
    'javascript link': '<a href="javascript:void(0)">x</a>',
    'external image': '<img alt="Training example" src="https://images.example.net/a.png">',
    'unlabelled screenshot': '<img alt="Booking screen" src="data:image/png;base64,iVBORw0KGgo=">',
    'external stylesheet': '<link rel="stylesheet" href="https://cdn.example.net/a.css">',
    'css import': '<style>@import "x.css";</style>',
    'css url': '<style>body{background:url(https://cdn.example.net/a.png)}</style>',
    'non-image data uri': '<a href="data:text/html;base64,PGgxPg==">x</a>',
    'unapproved link': '<a href="https://chat.example.net/share/1">x</a>',
    iframe: '<iframe src="about:blank"></iframe>',
  };
  for (const [name, html] of Object.entries(blocked)) {
    assert.notDeepEqual(validateGuide(html), [], `should block: ${name}`);
  }
});

test('the mock-up is labelled as a training example; employee approval is still pending; limits are stated', () => {
  assert.match(SOP, /<span class="training">Training example/);
  assert.match(SOP, /<strong>Training example\.<\/strong>/);
  assert.match(SOP, /employee approval is requested, not yet deployed and verified/);
  assert.ok((SOP.match(/PENDING/g) || []).length >= 3);
  for (const s of [
    'HubSpot and Central Dispatch cannot clear it.',
    'It does not authorize or charge a card, set payment to Authorized, set Booking Confirmed, assign a carrier, or trigger dispatch.',
    'The website never sets it.',
    'Monday–Friday, 9:00 a.m.–4:30 p.m. Eastern',
    'Amilcar',
  ]) assert.ok(SOP.includes(s), `missing: ${s}`);
});
