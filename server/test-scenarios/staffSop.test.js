// Staff SOP (Admin → Staff SOP): served only to admin and employee accounts, and the committed
// document carries no customer data or active content. Real route; sign-in stubbed by role.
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

test('committed SOP has no customer data, embedded images or active content', () => {
  const text = SOP.replace(/xmlns(:xlink)?="http:\/\/www\.w3\.org\/[^"]+"/g, '');
  assert.doesNotMatch(text, /RA-\d{5,}/, 'no quote references');
  assert.doesNotMatch(text, /\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/, 'no phone numbers');
  assert.doesNotMatch(text, /\$\s?\d/, 'no dollar amounts');
  assert.doesNotMatch(text, /data:[a-z]+\/[a-z0-9.+-]+[;,]/i, 'no data URIs (embedded images or files)');
  assert.doesNotMatch(text, /xlink:href|<image\b/i, 'no SVG-embedded images');
  assert.doesNotMatch(text, /<img\b/i, 'no images');
  assert.doesNotMatch(text, /<script\b/i, 'no scripts');
  assert.doesNotMatch(text, /\son[a-z]+\s*=/i, 'no inline event handlers');
  assert.doesNotMatch(text, /<iframe\b|<object\b|<embed\b|<form\b/i, 'no embedded documents or forms');
  const hosts = [...text.matchAll(/https?:\/\/([^/"'\s<)]+)/g)].map((m) => m[1].toLowerCase());
  assert.deepEqual([...new Set(hosts)], ['roadamericatransport.com'], 'links only to the Road America site');
});

test('employee approval is still marked pending; key limits are stated', () => {
  assert.match(SOP, /employee approval is requested, not yet deployed and verified/);
  assert.ok((SOP.match(/PENDING/g) || []).length >= 3);
  for (const s of [
    'HubSpot and Central Dispatch',
    'It does not authorize or charge a card, set payment to Authorized, set Booking Confirmed, assign a carrier, or trigger dispatch.',
    'The website never sets it.',
    'Monday–Friday, 9:00 a.m.–4:30 p.m. Eastern',
  ]) assert.ok(SOP.includes(s), `missing: ${s}`);
});
