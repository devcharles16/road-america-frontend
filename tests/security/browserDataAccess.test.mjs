// Fails if frontend code (shipped to every visitor) reads or writes a
// server-only table directly, calls a database function, or contains a
// server secret. The browser must go through the backend for these.
// Run: npm run test:security
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = path.join(root, 'src');

// The only tables the browser may use directly, and why.
const BROWSER_ALLOWED_TABLES = {
  blog_posts: 'public read of published posts',
  banners: 'public read of the site banner (writes go through /api/admin/banner)',
  profiles: "the signed-in user's own profile (role changes blocked in the database)",
};

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.(ts|tsx|js|jsx)$/.test(e.name) ? [p] : [];
  });
}
const sources = files(SRC).map((p) => ({ p: path.relative(root, p), text: fs.readFileSync(p, 'utf8') }));

test('browser code only touches approved tables directly', () => {
  const offenders = [];
  for (const { p, text } of sources) {
    for (const m of text.matchAll(/\.from\(\s*['"`]([a-zA-Z0-9_.]+)['"`]\s*\)/g)) {
      const name = m[1];
      // storage buckets use supabase.storage.from(...): allowed list doesn't apply
      const before = text.slice(Math.max(0, m.index - 40), m.index);
      if (/storage\s*$/.test(before.replace(/\s+/g, ' ').trimEnd()) || /storage\s*\.?\s*$/.test(before)) continue;
      if (!(name in BROWSER_ALLOWED_TABLES)) offenders.push(`${p}: .from("${name}")`);
    }
  }
  assert.deepEqual(offenders, [], `Direct table access from the browser:\n${offenders.join('\n')}`);
});

test('browser code never calls database functions (rpc)', () => {
  const offenders = sources.filter(({ text }) => /\.rpc\s*\(/.test(text)).map(({ p }) => p);
  assert.deepEqual(offenders, []);
});

test('browser code contains no server secrets or service-role keys', () => {
  const patterns = [
    /service_role/i,
    /SUPABASE_SERVICE_ROLE/i,
    /\bsk_(live|test)_[A-Za-z0-9]{8,}/,
    /\brk_(live|test)_[A-Za-z0-9]{8,}/,
    /\bsb_secret_[A-Za-z0-9]/,
    /HUBSPOT_(ACCESS_TOKEN|PRIVATE_APP)/i,
    /WEBHOOK_SECRET/i,
  ];
  const offenders = [];
  for (const { p, text } of sources) for (const re of patterns) if (re.test(text)) offenders.push(`${p}: ${re}`);
  assert.deepEqual(offenders, []);
});

test('the guard itself catches a forbidden access (self-check)', () => {
  const sample = 'const { data } = await supabase.from("quotes").select("*");';
  const m = [...sample.matchAll(/\.from\(\s*['"`]([a-zA-Z0-9_.]+)['"`]\s*\)/g)].map((x) => x[1]);
  assert.deepEqual(m, ['quotes']);
  assert.ok(!('quotes' in BROWSER_ALLOWED_TABLES));
});
