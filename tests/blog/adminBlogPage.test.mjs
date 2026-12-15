// Admin → Blog editor in a simulated browser (React 19 + jsdom). The real
// AdminBlogPage, BlogImageUpload and BlogCorrectionsPanel run; the API module
// is replaced by an in-memory fake that behaves like the fixed server
// (publication date kept, only sent fields changed). Image resizing (canvas)
// is stubbed. Nothing external is contacted.
// Run: npm run test:blog
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import * as esbuild from 'esbuild';
import crypto from 'node:crypto';
const hashOf = (t, e, c) => crypto.createHash('sha256').update([t, e ?? '', c].join('\u0000'), 'utf8').digest('hex');

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const ORIGINAL = '2026-10-29T14:00:00.000Z';
let mount, tmpDir, dom, view, api;

function makeApi() {
  const posts = [
    { id: 'p1', slug: 'how-to-prepare', title: 'How to Prepare', excerpt: 'Old excerpt', content: 'Body one', status: 'published',
      imageUrl: null, imageAlt: null, publishedAt: ORIGINAL, createdAt: ORIGINAL, updatedAt: ORIGINAL },
    { id: 'p2', slug: 'transit-times', title: 'Transit Times', excerpt: 'T', content: 'Body two', status: 'published',
      imageUrl: null, imageAlt: null, publishedAt: '2026-04-20T10:00:00.000Z', createdAt: ORIGINAL, updatedAt: ORIGINAL },
  ];
  const a = {
    posts, updates: [], uploads: [], pendingUpload: null, uploadCount: 0,
    async adminListPosts() { return posts.map((p) => ({ ...p })); },
    async adminCreatePost() { throw new Error('not used'); },
    async adminDeletePost() { throw new Error('not used'); },
    async adminUpdatePost(id, body) {
      a.updates.push({ id, body: JSON.parse(JSON.stringify(body)) });
      const p = posts.find((x) => x.id === id);
      if (a.conflictOn === id) throw new Error('This article was changed since it was loaded. Reload it and review before saving.');
      for (const k of ['title', 'excerpt', 'content', 'status', 'imageUrl', 'imageAlt', 'slug']) if (k in body) p[k] = body[k];
      p.updatedAt = new Date().toISOString();
      return { ...p };
    },
    // Upload stays pending until the test resolves or rejects it.
    adminUploadImage(blob, onProgress) {
      a.uploads.push(blob);
      return new Promise((resolve, reject) => {
        a.pendingUpload = {
          progress: (f) => onProgress?.(f),
          finish: () => { a.uploadCount++; resolve({ url: `https://cdn.test/blog-images/blog/2026/12/img${a.uploadCount}.webp`, path: 'x', bytes: 10, contentType: 'image/webp' }); },
          fail: (msg) => reject(new Error(msg)),
        };
      });
    },
  };
  return a;
}

before(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://app.test/admin/blog' });
  for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Node', 'File', 'Blob', 'Event']) {
    Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  if (!dom.window.Blob.prototype.text) {
    dom.window.Blob.prototype.text = function () {
      return new Promise((resolve) => { const r = new dom.window.FileReader(); r.onload = () => resolve(r.result); r.readAsText(this); });
    };
  }
  dom.window.URL.createObjectURL = () => 'blob:preview';
  dom.window.URL.revokeObjectURL = () => {};
  globalThis.URL.createObjectURL = () => 'blob:preview';
  globalThis.URL.revokeObjectURL = () => {};

  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-test-'));
  const outfile = path.join(tmpDir, 'blog.bundle.mjs');
  await esbuild.build({
    entryPoints: [path.join(here, 'entry.jsx')],
    bundle: true, format: 'esm', platform: 'browser', outfile, jsx: 'automatic',
    nodePaths: [path.join(root, 'node_modules')],
    define: { 'process.env.NODE_ENV': '"development"' },
    logLevel: 'warning',
    plugins: [{
      name: 'blog-test-stubs',
      setup(b) {
        b.onResolve({ filter: /services\/blogService$/ }, () => ({ path: 'blog-api', namespace: 'stub' }));
        b.onResolve({ filter: /lib\/blogImage$/ }, () => ({ path: 'blog-image', namespace: 'stub' }));
        b.onLoad({ filter: /^blog-api$/, namespace: 'stub' }, () => ({
          contents: ['adminListPosts', 'adminCreatePost', 'adminUpdatePost', 'adminDeletePost', 'adminUploadImage']
            .map((n) => `export const ${n} = (...a) => globalThis.__BLOG_API__.${n}(...a);`).join('\n'),
          loader: 'js',
        }));
        b.onLoad({ filter: /^blog-image$/, namespace: 'stub' }, () => ({
          contents: `export async function prepareBlogImage(file) {
            if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('"' + file.name + '" is not a JPEG, PNG or WebP image.');
            return { blob: file, width: 1600, height: 840, originalBytes: file.size, previewUrl: 'blob:preview' };
          }`,
          loader: 'js',
        }));
      },
    }],
  });
  ({ mount } = await import(pathToFileURL(outfile).href));
});
after(() => { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); });
beforeEach(() => { api = makeApi(); globalThis.__BLOG_API__ = api; view = mount(); });
afterEach(() => view.unmount());

globalThis.__dbg = () => view.el.textContent.slice(0, 900);
const tick = () => new Promise((r) => setTimeout(r, 0));
async function waitFor(fn, label, ms = 2000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = fn(); if (v) return v; } catch { /* retry */ }
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}: ${globalThis.__dbg()}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
const $ = (sel) => view.el.querySelector(sel);
const $$ = (sel) => [...view.el.querySelectorAll(sel)];
const button = (text) => $$('button').find((b) => b.textContent.trim() === text);
function type(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
}
function chooseFile(input, file) {
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
}
const jpeg = (name = 'truck.jpg') => new dom.window.File([new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3])], name, { type: 'image/jpeg' });
async function openPost(title) {
  await waitFor(() => postItems().length === 2, 'post list');
  const li = postItems().find((l) => l.textContent.includes(title));
  li.querySelector('button').click();
  await waitFor(() => $('#blog-title')?.value === title, 'editor open');
}
const postItems = () => $$('li').filter((l) => l.querySelector('button'));
const save = () => button('Save Changes');

test('featured image: preview + progress while uploading, Save disabled until done, confirmation after', async () => {
  await openPost('How to Prepare');
  chooseFile($('[data-testid="featured-upload"] input[type=file]'), jpeg());
  await waitFor(() => api.pendingUpload, 'upload start');
  await waitFor(() => $('[role=progressbar]'), 'progress bar');
  assert.equal(save().disabled, true, 'save disabled during upload');
  assert.ok($('[data-testid="featured-upload"] img[src="blob:preview"]'), 'local preview shown during upload');

  api.pendingUpload.progress(0.4);
  await waitFor(() => $('[role=progressbar]').getAttribute('aria-valuenow') === '40', 'progress 40%');
  assert.match($('[data-testid="featured-upload"]').textContent, /40%/);

  api.pendingUpload.finish();
  await waitFor(() => $('[data-testid="featured-preview"]'), 'featured preview');
  await waitFor(() => !save().disabled, 'save re-enabled after upload');
  assert.match($('[data-testid="featured-upload"]').textContent, /✓ Uploaded "truck.jpg"/);
  assert.equal($('[data-testid="featured-preview"]').getAttribute('src'), 'https://cdn.test/blog-images/blog/2026/12/img1.webp');
});

test('featured image: alt text required, then save persists; after refresh the image is still there', async () => {
  await openPost('How to Prepare');
  chooseFile($('[data-testid="featured-upload"] input[type=file]'), jpeg());
  await waitFor(() => api.pendingUpload, 'upload');
  api.pendingUpload.finish();
  await waitFor(() => $('#blog-image-alt') && !save().disabled, 'alt field');

  save().click();
  await waitFor(() => $('[role=alert]')?.textContent.includes('alt text'), 'alt required message');
  assert.equal(api.updates.length, 0);

  type($('#blog-image-alt'), 'Sedan on an open carrier');
  await tick();
  save().click();
  await waitFor(() => $$('[role=status]').some((s) => s.textContent.startsWith('Saved')), 'saved notice');
  assert.deepEqual(api.updates[0], {
    id: 'p1',
    body: { imageUrl: 'https://cdn.test/blog-images/blog/2026/12/img1.webp', imageAlt: 'Sedan on an open carrier' },
  });

  // "Refresh": remount the page and reopen the article.
  view.unmount(); view = mount();
  await openPost('How to Prepare');
  assert.equal($('[data-testid="featured-preview"]').getAttribute('src'), 'https://cdn.test/blog-images/blog/2026/12/img1.webp');
  assert.equal($('#blog-image-alt').value, 'Sedan on an open carrier');
  assert.match($('[data-testid="post-dates"]').textContent, /First published/);
  assert.equal(api.posts[0].publishedAt, ORIGINAL);
});

test('editing only the text keeps the existing image (image fields are not sent)', async () => {
  Object.assign(api.posts[0], { imageUrl: 'https://cdn.test/old.webp', imageAlt: 'Old photo' });
  await openPost('How to Prepare');
  type($('#blog-content'), 'Body one, edited');
  await tick();
  save().click();
  await waitFor(() => api.updates.length === 1, 'update');
  assert.deepEqual(api.updates[0].body, { content: 'Body one, edited', expectedHash: hashOf('How to Prepare', 'Old excerpt', 'Body one') });
  assert.equal(api.posts[0].imageUrl, 'https://cdn.test/old.webp');
});

test('replace then remove the featured image', async () => {
  Object.assign(api.posts[0], { imageUrl: 'https://cdn.test/old.webp', imageAlt: 'Old photo' });
  await openPost('How to Prepare');
  assert.ok(button('Remove image'));
  chooseFile($('[data-testid="featured-upload"] input[type=file]'), jpeg('new.jpg'));
  await waitFor(() => api.pendingUpload, 'upload');
  api.pendingUpload.finish();
  await waitFor(() => $('[data-testid="featured-preview"]').getAttribute('src').endsWith('img1.webp') && !save().disabled, 'replaced preview');
  type($('#blog-image-alt'), 'Enclosed trailer');
  await tick();
  save().click();
  await waitFor(() => api.updates.length === 1, 'replace saved');
  assert.deepEqual(api.updates[0].body, { imageUrl: 'https://cdn.test/blog-images/blog/2026/12/img1.webp', imageAlt: 'Enclosed trailer' });

  await waitFor(() => button('Remove image') && !save().disabled, 'editor reloaded');
  button('Remove image').click();
  await waitFor(() => !$('[data-testid="featured-preview"]'), 'preview gone');
  save().click();
  await waitFor(() => api.updates.length === 2, 'remove saved');
  assert.deepEqual(api.updates[1].body, { imageUrl: null, imageAlt: null });
  assert.equal(api.posts[0].imageUrl, null);
});

test('a failed upload shows a clear error and leaves the article unchanged', async () => {
  await openPost('How to Prepare');
  chooseFile($('[data-testid="featured-upload"] input[type=file]'), jpeg());
  await waitFor(() => api.pendingUpload, 'upload');
  api.pendingUpload.fail("Image storage isn't set up yet (the blog-images bucket is missing).");
  const alert = await waitFor(() => $$('[role=alert]').find((a) => a.textContent.includes('Upload failed')), 'error');
  assert.match(alert.textContent, /blog-images bucket is missing/);
  await waitFor(() => !save().disabled, 'save enabled after failure');
  assert.equal($('[data-testid="featured-preview"]'), null);

  chooseFile($('[data-testid="featured-upload"] input[type=file]'), new dom.window.File(['x'], 'photo.heic', { type: 'image/heic' }));
  await waitFor(() => $$('[role=alert]').some((a) => a.textContent.includes('not a JPEG, PNG or WebP')), 'type error');
  assert.equal(api.uploads.length, 1);
});

test('inline image: needs alt text, inserts markdown with that alt at the cursor', async () => {
  await openPost('How to Prepare');
  const ta = $('#blog-content');
  ta.setSelectionRange(4, 4);
  button('+ Insert Image').click();
  await waitFor(() => $('[data-testid="inline-image-panel"]'), 'inline panel');
  assert.equal($('[data-testid="inline-upload"] input[type=file]').disabled, true, 'picker disabled until alt text');
  type($('#inline-image-alt'), 'Inspection photo at pickup');
  await waitFor(() => !$('[data-testid="inline-upload"] input[type=file]').disabled, 'picker enabled');
  chooseFile($('[data-testid="inline-upload"] input[type=file]'), jpeg());
  await waitFor(() => api.pendingUpload, 'inline upload');
  assert.equal(save().disabled, true);
  api.pendingUpload.finish();
  await waitFor(() => $('#blog-content').value.includes('!['), 'inserted');
  assert.equal($('#blog-content').value, 'Body\n\n![Inspection photo at pickup](https://cdn.test/blog-images/blog/2026/12/img1.webp)\n\n one');
});

test('corrections panel: checks live text, requires a backup, applies only text fields, keeps dates', async () => {
  const pack = {
    format: 'road-america-blog-revisions', version: 1, description: 'test pack',
    posts: api.posts.map((p) => ({
      id: p.id, slug: p.slug,
      before: { title: p.title, excerpt: p.excerpt, content: p.content },
      after: { title: `${p.title} (fixed)`, excerpt: `${p.excerpt} fixed`, content: `${p.content} fixed` },
    })),
  };
  Object.assign(api.posts[1], { imageUrl: 'https://cdn.test/keep.webp', imageAlt: 'Keep me' });
  const downloads = [];
  const origClick = dom.window.HTMLAnchorElement.prototype.click;
  dom.window.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
  dom.window.confirm = (msg) => { assert.match(msg, /How to Prepare \(fixed\)[\s\S]*Transit Times \(fixed\)/); return true; };

  await waitFor(() => postItems().length === 2, 'list');
  const input = $('[data-testid="corrections-panel"] input[type=file]');
  chooseFile(input, new dom.window.File([JSON.stringify(pack)], 'pack.json', { type: 'application/json' }));
  await waitFor(() => $$('[data-testid="corrections-panel"] tr[data-state="ready"]').length === 2, 'plan ready');

  const apply = () => $$('[data-testid="corrections-panel"] button').find((b) => /^Apply \d+ corrections$/.test(b.textContent));
  assert.equal(apply().disabled, true, 'apply disabled before backup');
  button('Download backup').click();
  await waitFor(() => !apply().disabled, 'apply enabled after backup');
  assert.match(downloads[0], /^blog-backup-.*\.json$/);

  apply().click();
  await waitFor(() => $('[data-testid="corrections-panel"]').textContent.includes('Done. All corrections were applied'), 'done');
  assert.equal(api.updates.length, 2);
  for (const u of api.updates) assert.deepEqual(Object.keys(u.body).sort(), ['content', 'excerpt', 'expectedHash', 'title']);
  assert.equal(api.posts[0].publishedAt, ORIGINAL);
  assert.equal(api.posts[1].publishedAt, '2026-04-20T10:00:00.000Z');
  assert.equal(api.posts[1].imageUrl, 'https://cdn.test/keep.webp');
  assert.equal(api.posts[0].title, 'How to Prepare (fixed)');
  dom.window.HTMLAnchorElement.prototype.click = origClick;
});

test('corrections panel: an article edited since review blocks everything', async () => {
  const pack = {
    format: 'road-america-blog-revisions', version: 1,
    posts: api.posts.map((p) => ({ id: p.id, slug: p.slug, before: { title: p.title, excerpt: p.excerpt, content: p.content }, after: { title: 'X', excerpt: 'Y', content: 'Z' } })),
  };
  api.posts[1].content = 'someone edited this';
  await waitFor(() => postItems().length === 2, 'list');
  chooseFile($('[data-testid="corrections-panel"] input[type=file]'), new dom.window.File([JSON.stringify(pack)], 'pack.json'));
  await waitFor(() => $('[data-testid="corrections-panel"] tr[data-state="changed"]'), 'changed row');
  assert.match($('[data-testid="corrections-panel"]').textContent, /Nothing can be applied/);
  assert.equal(button('Download backup'), undefined);
  assert.equal(api.updates.length, 0);
});

test('a text save that conflicts with another edit shows the message and keeps the typed text', async () => {
  await openPost('How to Prepare');
  api.conflictOn = 'p1';
  type($('#blog-content'), 'My unsaved edit');
  await tick();
  save().click();
  await waitFor(() => $$('[role=alert]').some((a) => a.textContent.includes('changed since it was loaded')), 'conflict message');
  assert.equal($('#blog-content').value, 'My unsaved edit');
  assert.equal(api.posts[0].content, 'Body one');
});

test('the editor says uploaded images are public (featured and inline)', async () => {
  await openPost('How to Prepare');
  assert.match($('[data-testid="public-image-notice"]').textContent, /Uploaded images are public/);
  button('+ Insert Image').click();
  await waitFor(() => $('[data-testid="inline-image-panel"]'), 'inline panel');
  assert.match($('[data-testid="inline-image-panel"]').textContent, /Uploaded images are public/);
});
