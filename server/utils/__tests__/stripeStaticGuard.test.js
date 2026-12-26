// Repository static regression checks for the restricted Stripe facade (RA-01 Phase 2E, E1).
// Scans the server source (not tests, not node_modules) and fails if any code could reach Stripe
// other than through the reviewed facade operations. Detection does not depend on variable names.
// The rules are proven against deliberately bad fixtures (fixtures/stripe-static/*.js.txt, never
// executed) and a clean fixture that must pass.
//
// LIMITATIONS: this is a regression safeguard, not a guarantee. Static text matching cannot see
// code assembled at run time (string concatenation or encoding of hosts, paths or method names;
// eval/new Function), requests made inside dependencies, raw IP addresses or proxies, or Stripe
// access through variables whose values are computed. It complements, not replaces, the runtime
// facade, a restricted Stripe key and code review.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, '..', '..');
const FIXTURES = join(HERE, 'fixtures', 'stripe-static');
const STRIPE_CLIENT = 'utils/stripeClient.js';
const SKIP_DIRS = new Set(['node_modules', 'test-scenarios', '__tests__', '.git']);

const ALLOWED_CALLS = new Set([
  'paymentIntents.retrieve', 'paymentIntents.capture', 'paymentIntents.cancel',
  'checkout.sessions.create', 'checkout.sessions.retrieve', 'checkout.sessions.expire',
  'webhooks.constructEvent',
]);
// Stripe resource namespaces. Any call through one of them must be an allowed operation.
const NAMESPACES = [
  'paymentIntents', 'setupIntents', 'paymentMethods', 'customers', 'customerSessions', 'refunds', 'charges',
  'subscriptions', 'invoices', 'paymentLinks', 'billingPortal', 'transfers', 'payouts', 'disputes', 'checkout', 'webhooks',
];
const CALL_RE = new RegExp(`\\.(${NAMESPACES.join('|')})((?:\\.[A-Za-z_$][\\w$]*)+)\\s*\\(`, 'g');
const STRIPE_SPEC = `['"\`]stripe(?:/[^'"\`]*)?['"\`]`;
const IMPORT_RES = [
  new RegExp(`\\bfrom\\s*${STRIPE_SPEC}`),
  new RegExp(`\\bimport\\s*${STRIPE_SPEC}`),
  new RegExp(`\\bimport\\s*\\(\\s*${STRIPE_SPEC}\\s*\\)`),
  new RegExp(`\\brequire\\s*\\(\\s*${STRIPE_SPEC}\\s*\\)`),
];
const NEW_SDK_RE = /\bnew\s+Stripe\s*\(/;
// incrementAuthorization is caught by CALL_RE when called; as a bare word it appears legitimately in
// the reconciler's read-only wrapper, which refuses it.
const TOKEN_RE = /\b(off_session|setup_future_usage)\b/;
// Direct Stripe HTTP access, whatever the HTTP client (fetch, Axios, node:http/https, ...): Stripe API
// hosts, Stripe REST paths (not Supabase's /rest/v1/), the Stripe secret key, and the Stripe-Version
// header. Hosted Checkout (checkout.stripe.com), documentation and Dashboard links are not API hosts.
const STRIPE_API_HOST_RE = /\b(?:api|files|uploads|connect|meter-events)\.stripe\.com\b/i;
const STRIPE_API_PATH_RE = /(?<!rest)\/v1\/(?:payment_intents|setup_intents|payment_methods|customers|customer_sessions|checkout\/sessions|refunds|charges|subscriptions|invoices|payment_links|billing_portal|transfers|payouts|disputes|tokens|sources|accounts|balance|events|webhook_endpoints)\b/;
const SECRET_KEY_RE = /\bSTRIPE_SECRET_KEY\b/;
const STRIPE_VERSION_HEADER_RE = /\bStripe-Version\b/i;

/** Returns the rule violations in one source text. `rel` is the path relative to server/. */
export function scanSource(text, rel) {
  const violations = [];
  const exemptFromImportRules = rel === STRIPE_CLIENT;
  // Normalise member access so multi-line chains and quoted bracket access are matched too:
  //   a\n  .paymentIntents\n  .confirm(   ->   a.paymentIntents.confirm(
  //   a['paymentIntents']["confirm"](     ->   a.paymentIntents.confirm(
  const normalised = text
    .replace(/\[\s*(['"`])([A-Za-z_$][\w$]*)\1\s*\]/g, '.$2')
    .replace(/\s*\.\s*(?=[A-Za-z_$])/g, '.');
  if (!exemptFromImportRules) {
    if (IMPORT_RES.some((re) => re.test(text))) violations.push('stripe-sdk-import');
    if (NEW_SDK_RE.test(text)) violations.push('stripe-sdk-construct');
    if (TOKEN_RE.test(text)) violations.push('off-session-parameter');
    if (SECRET_KEY_RE.test(text)) violations.push('stripe-secret-key');
  }
  // Applied to every file, including the facade module (which needs none of them).
  if (STRIPE_API_HOST_RE.test(text)) violations.push('stripe-api-host');
  if (STRIPE_API_PATH_RE.test(text)) violations.push('stripe-api-path');
  if (STRIPE_VERSION_HEADER_RE.test(text)) violations.push('stripe-version-header');
  for (const m of normalised.matchAll(CALL_RE)) {
    const op = `${m[1]}${m[2]}`;
    if (!ALLOWED_CALLS.has(op)) violations.push(`unauthorised-call:${op}`);
  }
  return violations;
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(c|m)?js$/.test(name)) out.push(p);
  }
  return out;
}

describe('static Stripe access checks', () => {
  const files = walk(SERVER);
  const relOf = (p) => relative(SERVER, p).split(sep).join('/');

  test('the scan covers the production server source, including every known Stripe caller', () => {
    const rels = new Set(files.map(relOf));
    assert.ok(files.length > 40, `only ${files.length} files scanned`);
    for (const f of [STRIPE_CLIENT, 'routes/bookingRouter.js', 'routes/stripeWebhookRouter.js', 'routes/hubspotSyncRouter.js',
      'payments/authorizationReconciler.js', 'payments/authorizationAlerts.js', 'utils/cancellationPayment.js',
      'utils/cancellationFlow.js', 'utils/amountMismatchHold.js', 'utils/paymentAuthorizations.js', 'index.js']) {
      assert.ok(rels.has(f), `${f} not scanned`);
    }
    assert.ok(![...rels].some((r) => r.startsWith('node_modules/') || r.includes('__tests__/') || r.startsWith('test-scenarios/')), 'tests or dependencies scanned');
  });

  test('production server source has no unauthorised Stripe access', () => {
    const found = [];
    for (const p of files) for (const v of scanSource(readFileSync(p, 'utf8'), relOf(p))) found.push(`${relOf(p)}: ${v}`);
    assert.deepEqual(found, []);
  });

  test('only utils/stripeClient.js imports the Stripe SDK, and it does', () => {
    const importers = files.filter((p) => IMPORT_RES.some((re) => re.test(readFileSync(p, 'utf8')))).map(relOf);
    assert.deepEqual(importers, [STRIPE_CLIENT]);
  });
});

describe('static Stripe access checks detect each violation (fixtures)', () => {
  const EXPECTED = {
    'import-default.js.txt': 'stripe-sdk-import',
    'import-named.js.txt': 'stripe-sdk-import',
    'require-call.js.txt': 'stripe-sdk-import',
    'dynamic-import.js.txt': 'stripe-sdk-import',
    'subpath-import.js.txt': 'stripe-sdk-import',
    'new-sdk.js.txt': 'stripe-sdk-construct',
    'confirm-call.js.txt': 'unauthorised-call:paymentIntents.confirm',
    'create-pi.js.txt': 'unauthorised-call:paymentIntents.create',
    'increment.js.txt': 'unauthorised-call:paymentIntents.incrementAuthorization',
    'setup-intent.js.txt': 'unauthorised-call:setupIntents.create',
    'attach.js.txt': 'unauthorised-call:paymentMethods.attach',
    'customers.js.txt': 'unauthorised-call:customers.create',
    'refunds.js.txt': 'unauthorised-call:refunds.create',
    'session-list.js.txt': 'unauthorised-call:checkout.sessions.list',
    'multiline-chain.js.txt': 'unauthorised-call:paymentIntents.confirm',
    'bracket-access.js.txt': 'unauthorised-call:paymentIntents.confirm',
    'off-session.js.txt': 'off-session-parameter',
    'setup-future-usage.js.txt': 'off-session-parameter',
    'http-fetch.js.txt': 'stripe-api-host',
    'http-axios.js.txt': 'stripe-api-host',
    'http-node-https.js.txt': 'stripe-api-host',
    'http-node-http-constant.js.txt': 'stripe-api-host',
    'http-endpoint-constant.js.txt': 'stripe-api-host',
    'http-path-constant.js.txt': 'stripe-api-path',
    'http-secret-key-env.js.txt': 'stripe-secret-key',
    'http-version-header.js.txt': 'stripe-version-header',
  };
  const fixtureFiles = readdirSync(FIXTURES);

  test('every fixture is covered by an expectation', () => {
    assert.deepEqual(fixtureFiles.filter((f) => f !== 'clean.js.txt').sort(), Object.keys(EXPECTED).sort());
  });
  for (const [file, rule] of Object.entries(EXPECTED)) {
    test(`${file} -> ${rule}`, () => {
      const v = scanSource(readFileSync(join(FIXTURES, file), 'utf8'), `routes/${file}`);
      assert.ok(v.includes(rule), `expected ${rule}, got ${JSON.stringify(v)}`);
    });
  }
  test('variable names are irrelevant: the same call is caught whatever the client is called', () => {
    for (const name of ['stripe', 'pay', 'gateway', 'x', 'billing_client', '$s']) {
      assert.ok(scanSource(`await ${name}.paymentIntents.confirm(id);`, 'routes/x.js').includes('unauthorised-call:paymentIntents.confirm'), name);
    }
  });
  test('the clean fixture (allowed operations only) has no violations', () => {
    assert.deepEqual(scanSource(readFileSync(join(FIXTURES, 'clean.js.txt'), 'utf8'), 'routes/clean.js'), []);
  });
  test('direct HTTP fixtures are also caught by the Stripe REST path rule where they name an endpoint', () => {
    for (const f of ['http-fetch.js.txt', 'http-axios.js.txt', 'http-node-https.js.txt']) {
      assert.ok(scanSource(readFileSync(join(FIXTURES, f), 'utf8'), `routes/${f}`).includes('stripe-api-path'), f);
    }
  });
  test('direct Stripe HTTP access is caught whatever the client or variable is called', () => {
    for (const call of ['fetch(u)', 'got.post(u)', 'request(u)', 'undici.request(u)', 'superagent.get(u)', 'ky(u)']) {
      const v = scanSource(`const u = 'https://api.stripe.com/v1/customers'; await ${call};`, 'routes/x.js');
      assert.ok(v.includes('stripe-api-host') && v.includes('stripe-api-path'), call);
    }
  });
  test('legitimate Stripe links are not flagged: hosted Checkout, docs, Dashboard, Supabase REST', () => {
    for (const t of ["'https://checkout.stripe.com/c/pay/cs_test_x'", "'https://docs.stripe.com/api'", "'https://dashboard.stripe.com/payments'", "'https://stripe.com/docs'", '`${url}/rest/v1/customers`', '`${url}/rest/v1/payment_intents`']) {
      assert.deepEqual(scanSource(`const x = ${t};`, 'routes/x.js'), [], t);
    }
  });
  test('the facade module itself may read the secret key but must not contain direct API hosts or paths', () => {
    assert.deepEqual(scanSource('const k = process.env.STRIPE_SECRET_KEY;', STRIPE_CLIENT), []);
    assert.ok(scanSource("const h = 'api.stripe.com';", STRIPE_CLIENT).includes('stripe-api-host'));
  });
  test('the facade module itself may import the SDK but is still checked for unauthorised calls', () => {
    assert.deepEqual(scanSource("import Stripe from 'stripe';\nnew Stripe(k);", STRIPE_CLIENT), []);
    assert.deepEqual(scanSource('sdk.paymentIntents.confirm(id);', STRIPE_CLIENT), ['unauthorised-call:paymentIntents.confirm']);
  });
});
