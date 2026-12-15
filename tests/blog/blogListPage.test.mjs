// Public blog list (real BlogListPage + real fetchPublishedPosts) against a fake
// Supabase client: uses the saved image description as alt text, and still
// works before blog_images_setup.sql adds the image_alt column.
// Run: npm run test:blog
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
let mount, tmpDir;

const ROWS = [
  { id: 'a', slug: 'with-alt', title: 'With alt', excerpt: 'x', status: 'published', image_url: 'https://cdn.test/a.webp', image_alt: 'Sedan on an open carrier', published_at: '2026-10-29T00:00:00Z', created_at: '', updated_at: '' },
  { id: 'b', slug: 'no-alt', title: 'No alt', excerpt: 'y', status: 'published', image_url: 'https://cdn.test/b.webp', image_alt: null, published_at: '2026-10-28T00:00:00Z', created_at: '', updated_at: '' },
];

// Minimal PostgREST-like select ("alias:column" pairs). Errors like Postgres
// when a requested column doesn't exist.
function fakeSupabase({ hasAltColumn }) {
  const calls = [];
  return {
    calls,
    from() {
      let cols = '';
      const b = {
        select(c) { cols = c; calls.push(c); return b; },
        eq() { return b; },
        order() { return b; },
        then(res, rej) {
          const pairs = cols.split(',').map((s) => s.trim()).map((s) => (s.includes(':') ? s.split(':') : [s, s]));
          if (!hasAltColumn && pairs.some(([, c]) => c === 'image_alt')) {
            return Promise.resolve({ data: null, error: { code: '42703', message: 'column blog_posts.image_alt does not exist' } }).then(res, rej);
          }
          const data = ROWS.map((r) => Object.fromEntries(pairs.map(([a, c]) => [a, r[c] ?? null])));
          return Promise.resolve({ data, error: null }).then(res, rej);
        },
      };
      return b;
    },
  };
}

before(async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'https://app.test/blog', pretendToBeVisual: true });
  for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bloglist-test-'));
  const outfile = path.join(tmpDir, 'list.bundle.mjs');
  await esbuild.build({
    entryPoints: [path.join(here, 'listEntry.jsx')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile,
    jsx: 'automatic',
    nodePaths: [path.join(root, 'node_modules')],
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env': '{}' },
    logLevel: 'error',
    plugins: [{
      name: 'list-stubs',
      setup(b) {
        b.onResolve({ filter: /lib\/supabaseClient$/ }, () => ({ path: 'sb', namespace: 'stub' }));
        b.onResolve({ filter: /services\/apiClient$/ }, () => ({ path: 'api', namespace: 'stub' }));
        b.onLoad({ filter: /^sb$/, namespace: 'stub' }, () => ({
          contents: 'export const supabase = new Proxy({}, { get: (_t, k) => globalThis.__SB__[k] });',
          loader: 'js',
        }));
        b.onLoad({ filter: /^api$/, namespace: 'stub' }, () => ({
          contents: 'export async function getAccessTokenOrThrow() { throw new Error("not used"); }',
          loader: 'js',
        }));
      },
    }],
  });
  ({ mount } = await import(pathToFileURL(outfile).href));
});
after(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function render(hasAltColumn) {
  const sb = fakeSupabase({ hasAltColumn });
  globalThis.__SB__ = sb;
  const view = mount();
  const end = Date.now() + 2000;
  while (view.el.querySelectorAll('img').length < 2) {
    if (Date.now() > end) throw new Error('list did not render: ' + view.el.textContent.slice(0, 300));
    await new Promise((r) => setTimeout(r, 5));
  }
  const alts = [...view.el.querySelectorAll('img')].map((i) => i.getAttribute('alt'));
  view.unmount();
  return { alts, calls: sb.calls };
}

test('after the migration: the list requests image_alt and uses it as alt text', async () => {
  const { alts, calls } = await render(true);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /imageAlt:image_alt/);
  assert.deepEqual(alts, ['Sedan on an open carrier', '']);
});

test('before the migration: the list retries without image_alt and still shows the posts', async () => {
  const { alts, calls } = await render(false);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1], /image_alt/);
  assert.deepEqual(alts, ['', '']);
});
