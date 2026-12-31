// The scheduled exposure monitor: detection rules (including empty tables) and
// confidentiality of its public output.
// Run: npm run test:security
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classify, isExposed, TABLES, LOCKED } from '../../scripts/security/check-public-exposure.mjs';

// A key shaped like Supabase's public anon key (the check refuses other keys).
const ANON_KEY = ['e30', Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url'), 'sig'].join('.');
const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/security/check-public-exposure.mjs');

test('locked tables: only "permission denied" is ok; a grant is caught even with zero rows', () => {
  assert.equal(classify('locked', 401), 'ok');
  assert.equal(classify('locked', 403), 'ok');
  assert.equal(classify('locked', 200, '*/0'), 'exposed', 'empty table but privilege granted');
  assert.equal(classify('locked', 200, '0-292/293'), 'exposed');
  assert.equal(classify('locked', 404), 'unverified');
  assert.equal(classify('locked', 500), 'unverified');
});

test('row-protected tables: denied or zero visible rows ok; visible rows exposed; unknown is a failure', () => {
  assert.equal(classify('row-protected', 401), 'ok');
  assert.equal(classify('row-protected', 200, '*/0'), 'ok');
  assert.equal(classify('row-protected', 206, '0-0/1'), 'exposed');
  assert.equal(classify('row-protected', 200, '*/*'), 'unverified');
  assert.equal(isExposed(200, '0-292/293'), true);
});

test('all 15 private tables use the strict (locked) check', () => {
  assert.deepEqual([...LOCKED].sort(), [
    'booking_audit_log', 'booking_cancellations', 'booking_details', 'booking_selections', 'business_inquiries',
    'customer_notification_preferences', 'journey_events', 'payment_authorizations', 'profiles', 'quotes',
    'ra_project_history', 'ra_projects', 'ra_vision', 'ra_vision_history', 'shipments',
  ]);
  assert.equal(TABLES.length, 15);
});

function runScript(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script], { env: { ...process.env, ...env } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}

async function runAgainst(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const report = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mon-')), 'report.txt');
  try {
    const r = await runScript({ SUPABASE_URL: `http://127.0.0.1:${server.address().port}`, SUPABASE_ANON_KEY: ANON_KEY, REPORT_FILE: report });
    return { ...r, report: fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : '' };
  } finally {
    server.close();
  }
}
const tableOf = (req) => req.url.split('/rest/v1/')[1].split('?')[0];

test('end to end: an empty table that becomes readable fails the check; public output names nothing', async () => {
  const r = await runAgainst((req, res) => {
    const table = tableOf(req);
    if (table === 'shipments') { res.writeHead(200, { 'content-range': '*/0' }); return res.end(); } // granted, empty
    if (LOCKED.includes(table)) { res.writeHead(401); return res.end(); }
    res.writeHead(200, { 'content-range': '*/0' }); res.end();
  });
  assert.equal(r.code, 1);
  assert.equal(r.out.trim(), 'Scheduled check: FAIL (details sent privately)');
  for (const t of TABLES) assert.ok(!r.out.includes(t), `public output must not mention ${t}`);
  assert.match(r.report, /^FAIL: 1 problem/);
  assert.match(r.report, /shipments \[locked\]: EXPOSED/);
});

test('end to end: healthy state passes; missing configuration fails without details', async () => {
  const ok = await runAgainst((req, res) => {
    if (LOCKED.includes(tableOf(req))) { res.writeHead(401); return res.end(); }
    res.writeHead(200, { 'content-range': '*/0' }); res.end();
  });
  assert.equal(ok.code, 0);
  assert.equal(ok.out.trim(), 'Scheduled check: PASS');
  const missing = await runScript({ SUPABASE_URL: '', SUPABASE_ANON_KEY: '' });
  assert.equal(missing.code, 2);
  assert.equal(missing.out.trim(), 'Scheduled check: CONFIG MISSING');
});

test('the check refuses a service-role key (no requests are made)', async () => {
  let hits = 0;
  const server = http.createServer((req, res) => { hits++; res.writeHead(401); res.end(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const svc = ['e30', Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url'), 'sig'].join('.');
  const r = await runScript({ SUPABASE_URL: `http://127.0.0.1:${server.address().port}`, SUPABASE_ANON_KEY: svc });
  server.close();
  assert.equal(r.code, 2);
  assert.equal(r.out.trim(), 'Scheduled check: CONFIG MISSING');
  assert.equal(hits, 0);
});
