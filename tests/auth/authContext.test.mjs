// Regression tests for the Supabase auth-lock deadlock ("Loading your account…" /
// "[Auth] Timeout in profiles(role, full_name) after 15000ms") and stale role results.
//
// Runs the real src/context/AuthContext.tsx (React 19 + jsdom) against fakeSupabase.mjs, which
// copies the auth-js 2.86 locking that matters: one exclusive auth lock, session recovery and
// INITIAL_SESSION emitted under the lock with subscribers awaited, and every database query
// calling auth.getSession() (which needs the lock) before it is sent.
//
// Run: npm run test:auth
// Compare another version of the file: AUTH_CONTEXT=path/to/AuthContext.tsx npm run test:auth
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import * as esbuild from 'esbuild';
import { createFakeSupabase } from './fakeSupabase.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const authContextPath = path.resolve(process.env.AUTH_CONTEXT || path.join(root, 'src/context/AuthContext.tsx'));

const USERS = {
  'admin@test': { id: 'u-admin', role: 'admin', name: 'Admin Test' },
  'emp@test': { id: 'u-emp', role: 'employee', name: 'Employee Test' },
  'client@test': { id: 'u-client', role: 'client', name: 'Client Test' },
};

let mount;
let tmpDir;
const reactWarnings = [];
const origError = console.error;

before(async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://app.test/' });
  for (const k of ['window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'HTMLElement', 'Node']) {
    Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  console.error = (...a) => {
    const s = a.map(String).join(' ');
    if (/Warning|act\(|unmounted/.test(s)) reactWarnings.push(s);
  };

  // Bundle the real AuthContext with the Supabase client and admin-key helper replaced by test stubs.
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-test-'));
  const outfile = path.join(tmpDir, 'auth.bundle.mjs');
  await esbuild.build({
    entryPoints: [path.join(here, 'entry.jsx')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile,
    jsx: 'automatic',
    nodePaths: [path.join(root, 'node_modules')],
    define: { 'process.env.NODE_ENV': '"development"' },
    logLevel: 'warning',
    plugins: [{
      name: 'auth-test-stubs',
      setup(b) {
        b.onResolve({ filter: /^__AUTH_CONTEXT__$/ }, () => ({ path: authContextPath }));
        b.onResolve({ filter: /lib\/supabaseClient$/ }, () => ({ path: 'fake-sb', namespace: 'stub' }));
        b.onResolve({ filter: /utils\/adminAuth$/ }, () => ({ path: 'admin-auth', namespace: 'stub' }));
        b.onLoad({ filter: /^fake-sb$/, namespace: 'stub' }, () => ({
          contents: 'export const supabase = new Proxy({}, { get: (_t, k) => globalThis.__FAKE_SB__[k] });',
          loader: 'js',
        }));
        b.onLoad({ filter: /^admin-auth$/, namespace: 'stub' }, () => ({ contents: 'export function clearAdminKey() {}', loader: 'js' }));
      },
    }],
  });
  ({ mount } = await import(pathToFileURL(outfile).href));
});

after(() => {
  console.error = origError;
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------- helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const A = () => globalThis.__AUTH__;
const snap = () => {
  const a = A();
  return a ? { loading: a.loading, user: a.user?.email ?? null, role: a.role === undefined ? 'undefined' : a.role, roleError: a.roleError } : null;
};
async function waitFor(pred, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (A() && pred(A())) return true;
    await sleep(10);
  }
  return false;
}
const settled = (role, email) => (a) =>
  !a.loading && a.role === role && (a.user?.email ?? null) === email && a.roleError === null;

let page = null; // { sb, m }
/** A full page load: new Supabase client, new React tree. */
function newPage(opts = {}, mountOpts = {}) {
  closePage();
  globalThis.__AUTH__ = undefined;
  const sb = createFakeSupabase({ users: USERS, ...opts });
  globalThis.__FAKE_SB__ = sb;
  page = { sb, m: mount(mountOpts) };
  return sb;
}
function closePage() {
  if (page) {
    try { page.m.unmount(); } catch { /* already unmounted */ }
    page = null;
  }
}
/** Login exactly like AdminLoginPage / ClientLoginPage. */
async function login(sb, email) {
  await sb.auth.signInWithPassword({ email, password: 'x' });
  await A().refreshAuth();
}
/** Role resolves well within the app's 15s timeout, with the lookup actually sent with the session token. */
async function expectRole(step, sb, role, email, sentBefore = 0) {
  assert.ok(
    await waitFor(settled(role, email), 1500),
    `${step}: not resolved in 1.5s: ${JSON.stringify(snap())}, profile requests sent=${sb.requests.length - sentBefore}`,
  );
  const sent = sb.requests.slice(sentBefore);
  assert.ok(sent.length >= 1, `${step}: no profile lookup was sent`);
  assert.ok(sent.every((r) => r.token && r.token.startsWith(`token-${email}`)), `${step}: lookup sent without the session token`);
  await sleep(300);
  assert.ok(settled(role, email)(A()), `${step}: state changed after resolving: ${JSON.stringify(snap())}`);
}
const loggedOut = settled(null, null);

function authTest(name, fn) {
  test(name, async () => {
    try { await fn(); } finally { closePage(); await sleep(30); }
  });
}

// ---------- admin journeys ----------
authTest('sign in resolves the admin role', async () => {
  const sb = newPage();
  assert.ok(await waitFor((a) => !a.loading, 1500), 'logged-out start did not settle');
  await login(sb, 'admin@test');
  await expectRole('sign in', sb, 'admin', 'admin@test');
});

authTest('refreshing an admin page three times resolves the role every time (no lock deadlock)', async () => {
  let sb = newPage();
  await waitFor((a) => !a.loading, 1500);
  await login(sb, 'admin@test');
  await expectRole('sign in', sb, 'admin', 'admin@test');
  for (let i = 1; i <= 3; i++) {
    sb = newPage({ storedUser: 'admin@test' });
    await expectRole(`reload ${i}`, sb, 'admin', 'admin@test');
  }
});

authTest('reopening the site with a saved session resolves the role', async () => {
  const sb = newPage({ storedUser: 'admin@test' });
  await expectRole('reopen', sb, 'admin', 'admin@test');
});

authTest('reopening with an expired access token (refreshed on load) resolves the role', async () => {
  const sb = newPage({ storedUser: 'admin@test', storedExpired: true });
  await expectRole('reopen expired', sb, 'admin', 'admin@test');
});

authTest('token refresh / tab refocus while signed in keeps the role and never blocks getSession', async () => {
  const sb = newPage({ storedUser: 'emp@test' });
  await expectRole('initial', sb, 'employee', 'emp@test');
  await sb.auth.recover();
  const g = await Promise.race([sb.auth.getSession().then(() => 'ok'), sleep(500).then(() => 'blocked')]);
  assert.equal(g, 'ok', 'getSession blocked after recovery');
  assert.ok(await waitFor(settled('employee', 'emp@test'), 1000), `after recovery: ${JSON.stringify(snap())}`);
});

authTest('sign out, sign back in as the same admin, then refresh', async () => {
  let sb = newPage({ storedUser: 'admin@test' });
  await expectRole('start', sb, 'admin', 'admin@test');
  await A().logout();
  assert.ok(await waitFor(loggedOut, 1500), `after logout: ${JSON.stringify(snap())}`);
  await sleep(200);
  assert.ok(loggedOut(A()), `logout state changed: ${JSON.stringify(snap())}`);
  const before = sb.requests.length;
  await login(sb, 'admin@test');
  await expectRole('signed back in', sb, 'admin', 'admin@test', before);
  sb = newPage({ storedUser: 'admin@test' });
  await expectRole('refresh after re-login', sb, 'admin', 'admin@test');
});

authTest('switching users (admin -> logout -> client) shows only the new user role', async () => {
  const sb = newPage({ storedUser: 'admin@test' });
  await expectRole('initial', sb, 'admin', 'admin@test');
  await A().logout();
  await waitFor(loggedOut, 1500);
  await login(sb, 'client@test');
  assert.ok(await waitFor(settled('client', 'client@test'), 1500), `after switch: ${JSON.stringify(snap())}`);
});

// ---------- stale results ----------
authTest('a stale role success arriving after logout does not sign the user back in', async () => {
  const sb = newPage({ profileBehavior: { 'u-admin': { default: { delayMs: 400 } } } });
  await waitFor((a) => !a.loading, 1500);
  sb.auth.signInWithPassword({ email: 'admin@test' });
  await sleep(80);
  await A().logout();
  await sleep(700);
  assert.ok(loggedOut(A()), `stale success applied: ${JSON.stringify(snap())}`);
});

authTest('a stale role failure arriving after logout does not leave role undefined with an error', async () => {
  const sb = newPage({ profileBehavior: { 'u-admin': { default: { delayMs: 300, throws: '[Auth] Timeout in profiles(role, full_name) after 15000ms' } } } });
  await waitFor((a) => !a.loading, 1500);
  sb.auth.signInWithPassword({ email: 'admin@test' });
  await sleep(80);
  await A().logout();
  await sleep(600);
  assert.ok(loggedOut(A()), `stale failure applied: ${JSON.stringify(snap())}`);
});

authTest('a stale failure from an earlier session of the same user is ignored after re-login', async () => {
  const sb = newPage({ profileBehavior: { 'u-admin': { 0: { delayMs: 500, throws: 'old lookup failed' }, default: { delayMs: 5 } } } });
  await waitFor((a) => !a.loading, 1500);
  sb.auth.signInWithPassword({ email: 'admin@test' });
  await sleep(80);
  await A().logout();
  await login(sb, 'admin@test');
  await sleep(700);
  assert.ok(settled('admin', 'admin@test')(A()), `stale same-user failure applied: ${JSON.stringify(snap())}`);
});

authTest("the previous user's late role is not applied to the next user", async () => {
  const sb = newPage({ profileBehavior: { 'u-admin': { default: { delayMs: 500 } } } });
  await waitFor((a) => !a.loading, 1500);
  sb.auth.signInWithPassword({ email: 'admin@test' });
  await sleep(80);
  await A().logout();
  await login(sb, 'client@test');
  await sleep(700);
  assert.ok(settled('client', 'client@test')(A()), `previous user's role leaked: ${JSON.stringify(snap())}`);
});

// ---------- lifecycle ----------
authTest('auth work queued just before unmount never runs', async () => {
  const sb = newPage();
  await waitFor((a) => !a.loading, 1500);
  const before = sb.requests.length;
  sb.auth.emitSync('SIGNED_IN', 'admin@test');
  closePage(); // same tick: queued work must be dropped
  await sleep(300);
  assert.equal(sb.requests.length, before, 'profile lookup ran after unmount');
});

authTest('React StrictMode remount still hydrates a stored session', async () => {
  const sb = newPage({ storedUser: 'admin@test' }, { strict: true });
  await expectRole('strict mode', sb, 'admin', 'admin@test');
});

test('no React warnings were logged', () => {
  assert.deepEqual(reactWarnings, []);
});
