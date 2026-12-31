// HubSpot is the single source of truth for Silver/Gold pricing, including the
// U.S. Virgin Islands ocean freight charge (owner decision, 2026-12-30). This
// check fails if the site or backend ever hardcodes that charge or repeats the
// HubSpot pricing formula, so a HubSpot change keeps flowing through to new
// quotes with no code change. Run: npm run test:security
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKIP = new Set(['node_modules', '__tests__', 'test-scenarios', 'dist']);

function files(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(p));
    else if (/\.(js|mjs|ts|tsx|html)$/.test(entry.name)) out.push(p);
  }
  return out;
}

// Inputs only HubSpot's calculated properties should use.
const FORBIDDEN_INPUTS = [
  [/\bcarrier_pay\b|\broute_miles\b|\bcd_market_price\b/, 'a HubSpot pricing input'],
];

// The amounts and rates inside HubSpot's formulas are confidential and this
// repository is public, so they are not written here. They are read from
// PRICING_GUARD_PATTERNS (a repository secret in CI) or from the untracked
// file tests/security/pricing-guard.local.json: a JSON array of
// [regular expression source, description] pairs.
function privatePatterns() {
  let raw = process.env.PRICING_GUARD_PATTERNS || '';
  const local = path.join(root, 'tests', 'security', 'pricing-guard.local.json');
  if (!raw && fs.existsSync(local)) raw = fs.readFileSync(local, 'utf8');
  if (!raw) return null;
  // Never echo the configured values: JSON and RegExp error messages quote
  // their input, and CI masks only the whole secret, not fragments of it.
  let list;
  try { list = JSON.parse(raw); } catch { throw new Error('PRICING_GUARD_PATTERNS is not valid JSON (value not shown).'); }
  if (!Array.isArray(list) || list.length === 0) throw new Error('PRICING_GUARD_PATTERNS must be a non-empty JSON array (value not shown).');
  return list.map((entry, i) => {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') throw new Error(`PRICING_GUARD_PATTERNS entry ${i + 1} is not a [pattern, description] pair (value not shown).`);
    try { return [new RegExp(entry[0]), String(entry[1] ?? `pattern ${i + 1}`)]; } catch { throw new Error(`PRICING_GUARD_PATTERNS entry ${i + 1} is not a valid regular expression (value not shown).`); }
  });
}

function offendersFor(patterns) {
  const offenders = [];
  for (const file of [...files(path.join(root, 'src')), ...files(path.join(root, 'server'))]) {
    const text = fs.readFileSync(file, 'utf8');
    for (const [re, what] of patterns) if (re.test(text)) offenders.push(`${path.relative(root, file)}: ${what}`);
  }
  return offenders;
}

test('no downstream copy of HubSpot pricing inputs', () => {
  assert.deepEqual(offendersFor(FORBIDDEN_INPUTS), []);
});

const patterns = privatePatterns();
test('no downstream copy of HubSpot formula amounts or rates', { skip: patterns ? false : 'PRICING_GUARD_PATTERNS not configured' }, () => {
  assert.ok(patterns.length > 0);
  assert.deepEqual(offendersFor(patterns), []);
});

test('the Gold total is only ever the value received from the HubSpot pricing sync', () => {
  const sync = fs.readFileSync(path.join(root, 'server/routes/hubspotSyncRouter.js'), 'utf8');
  assert.match(sync, /gold_total_price: goldTotal/);
  assert.match(sync, /const goldTotal = toNumberOrNull\(body\.gold_package__total_price\)/);
});
