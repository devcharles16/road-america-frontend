// Blog admin routes: image upload, save/refresh/replace/remove, alt text,
// publication-date preservation, edit conflicts and admin-only access.
// Real router; sign-in stubbed (role from the x-test-role header); in-memory
// database and storage. Nothing external is contacted.
import { test, mock, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const ORIGINAL_DATE = '2026-10-29T14:00:00.000Z';
let db;
let storage;
function resetDb() {
  db = {
    blog_posts: [
      { id: 'p1', slug: 'how-to-prepare', title: 'How to Prepare', excerpt: 'Old excerpt', content: 'Body one',
        status: 'published', image_url: null, image_alt: null, published_at: ORIGINAL_DATE,
        created_at: '2026-10-29T13:00:00.000Z', updated_at: '2026-10-29T14:00:00.000Z' },
      { id: 'p2', slug: 'draft-post', title: 'Draft', excerpt: null, content: 'Draft body',
        status: 'draft', image_url: null, image_alt: null, published_at: null,
        created_at: '2026-11-01T10:00:00.000Z', updated_at: '2026-11-01T10:00:00.000Z' },
    ],
  };
  storage = { buckets: { 'blog-images': new Map() } };
}
// Runs once, right after the route's first read of a row: simulates another
// admin's edit landing between the read/hash check and the update.
let afterRead = null;
resetDb();
beforeEach(() => { resetDb(); afterRead = null; });

function from(table) {
  const st = { filters: [], op: 'select', payload: null, single: null };
  const run = () => {
    const rows = db[table];
    const match = (r) => st.filters.every((f) => f(r));
    if (st.op === 'insert') {
      const row = { id: `p${rows.length + 1}`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), image_alt: null, ...st.payload };
      rows.push(row);
      return { data: row, error: null };
    }
    if (st.op === 'update') {
      const hit = rows.filter(match);
      hit.forEach((r) => Object.assign(r, st.payload));
      return { data: st.single ? hit[0] ?? null : hit, error: null };
    }
    if (st.op === 'delete') {
      db[table] = rows.filter((r) => !match(r));
      return { data: null, error: null };
    }
    const hit = rows.filter(match).map((r) => ({ ...r }));
    if (afterRead) { const fn = afterRead; afterRead = null; fn(); }
    return { data: st.single ? hit[0] ?? null : hit, error: null };
  };
  const b = {
    select() { return b; },
    insert(p) { st.op = 'insert'; st.payload = p; return b; },
    update(p) { st.op = 'update'; st.payload = p; return b; },
    delete() { st.op = 'delete'; return b; },
    eq(c, v) { st.filters.push((r) => r[c] === v); return b; },
    is(c, v) { st.filters.push((r) => r[c] === v); return b; },
    order() { return b; },
    maybeSingle() { st.single = 'maybe'; return b; },
    single() { st.single = 'one'; return b; },
    then(res, rej) { return Promise.resolve(run()).then(res, rej); },
  };
  return b;
}
const fakeStorage = {
  from(bucket) {
    return {
      async upload(path, bytes, opts) {
        const b = storage.buckets[bucket];
        if (!b) return { error: { message: 'Bucket not found' } };
        b.set(path, { bytes, contentType: opts.contentType });
        return { data: { path }, error: null };
      },
      getPublicUrl(path) { return { data: { publicUrl: `https://example.supabase.co/storage/v1/object/public/${bucket}/${path}` } }; },
    };
  },
};

// Auth stub mirrors middleware/auth.js: 401 without a user, 403 for the wrong role.
mock.module('../supabaseClient.js', { exports: { default: { from, storage: fakeStorage } } });
mock.module('../middleware/auth.js', {
  exports: {
    requireAuth: (req, res, next) => {
      const role = req.headers['x-test-role'];
      if (!role) return res.status(401).json({ error: 'Missing token' });
      req.userRole = role; next();
    },
    requireRole: (role) => (req, res, next) => (req.userRole === role ? next() : res.status(403).json({ error: 'Forbidden' })),
  },
});

const { default: blogRouter, contentHash } = await import('../routes/blogRouter.js');
const app = express(); app.use(express.json()); app.use('/api', blogRouter);
const server = app.listen(0); after(() => server.close());
const base = () => `http://127.0.0.1:${server.address().port}/api`;
const admin = { 'x-test-role': 'admin' };
const json = (h = admin) => ({ ...h, 'content-type': 'application/json' });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);

const upload = (bytes, type, headers = admin) =>
  fetch(`${base()}/admin/blog/images`, { method: 'POST', headers: { ...headers, 'content-type': type }, body: bytes });
const patch = (id, body, headers = admin) =>
  fetch(`${base()}/admin/blog/${id}`, { method: 'PATCH', headers: json(headers), body: JSON.stringify(body) });
const getPublic = async (slug) => (await fetch(`${base()}/blog/${slug}`)).json();

test('upload: JPEG, PNG and WebP are stored in blog-images and return a public URL', async () => {
  for (const [bytes, type, ext] of [[JPEG, 'image/jpeg', 'jpg'], [PNG, 'image/png', 'png'], [WEBP, 'image/webp', 'webp']]) {
    const r = await upload(bytes, type);
    assert.equal(r.status, 201, type);
    const body = await r.json();
    assert.match(body.path, new RegExp(`^blog/\\d{4}/\\d{2}/[0-9a-f-]{36}\\.${ext}$`));
    assert.equal(body.url, `https://example.supabase.co/storage/v1/object/public/blog-images/${body.path}`);
    assert.equal(storage.buckets['blog-images'].get(body.path).contentType, type);
  }
});

test('upload: rejects wrong types, disguised files, empty and oversized files with clear messages', async () => {
  let r = await upload(Buffer.from('GIF89a'), 'image/gif');
  assert.equal(r.status, 415);
  r = await upload(Buffer.from('<svg></svg>'), 'image/png');
  assert.equal(r.status, 415);
  assert.match((await r.json()).error, /valid JPEG, PNG or WebP/);
  r = await upload(Buffer.alloc(0), 'image/png');
  assert.equal(r.status, 400);
  r = await upload(Buffer.concat([JPEG, Buffer.alloc(5 * 1024 * 1024)]), 'image/jpeg');
  assert.equal(r.status, 413);
  assert.match((await r.json()).error, /larger than 5 MB/);
  assert.equal(storage.buckets['blog-images'].size, 0);
});

test('upload: a missing bucket is reported as a setup problem, not a silent failure', async () => {
  delete storage.buckets['blog-images'];
  const r = await upload(PNG, 'image/png');
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /blog-images bucket is missing/);
});

test('upload and blog writes are admin only (401 signed out, 403 for other roles)', async () => {
  assert.equal((await upload(PNG, 'image/png', {})).status, 401);
  assert.equal((await upload(PNG, 'image/png', { 'x-test-role': 'employee' })).status, 403);
  assert.equal((await patch('p1', { title: 'x' }, {})).status, 401);
  assert.equal((await patch('p1', { title: 'x' }, { 'x-test-role': 'client' })).status, 403);
  assert.equal((await fetch(`${base()}/admin/blog`, { headers: { 'x-test-role': 'employee' } })).status, 403);
  assert.equal(storage.buckets['blog-images'].size, 0);
  assert.equal(db.blog_posts[0].title, 'How to Prepare');
});

test('featured image: save, refresh, replace, edit text (image kept), remove', async () => {
  const first = await (await upload(JPEG, 'image/jpeg')).json();
  let r = await patch('p1', { imageUrl: first.url, imageAlt: '  Car loaded on an open carrier  ' });
  assert.equal(r.status, 200);

  let pub = await getPublic('how-to-prepare'); // "refresh"
  assert.equal(pub.imageUrl, first.url);
  assert.equal(pub.imageAlt, 'Car loaded on an open carrier');

  const second = await (await upload(PNG, 'image/png')).json();
  await patch('p1', { imageUrl: second.url, imageAlt: 'Enclosed trailer' });
  pub = await getPublic('how-to-prepare');
  assert.equal(pub.imageUrl, second.url);
  assert.equal(pub.imageAlt, 'Enclosed trailer');

  // Editing only text does not touch the image.
  await patch('p1', { title: 'How to Prepare Your Car', content: 'New body', status: 'published' });
  pub = await getPublic('how-to-prepare');
  assert.equal(pub.imageUrl, second.url);
  assert.equal(pub.imageAlt, 'Enclosed trailer');
  assert.equal(pub.title, 'How to Prepare Your Car');

  await patch('p1', { imageUrl: null, imageAlt: null });
  pub = await getPublic('how-to-prepare');
  assert.equal(pub.imageUrl, null);
  assert.equal(pub.imageAlt, null);
  // The stored file is not deleted (kept for recovery).
  assert.equal(storage.buckets['blog-images'].size, 2);
});

test('publication date: kept on edit, re-save, unpublish and republish; updated_at tracks changes', async () => {
  const r = await patch('p1', { title: 'Edited', status: 'published' });
  const body = await r.json();
  assert.equal(body.publishedAt, ORIGINAL_DATE);
  assert.notEqual(body.updatedAt, '2026-10-29T14:00:00.000Z');
  assert.ok(Date.parse(body.updatedAt) > Date.parse(ORIGINAL_DATE));

  await patch('p1', { status: 'draft' });
  assert.equal(db.blog_posts[0].published_at, ORIGINAL_DATE);
  await patch('p1', { status: 'published' });
  assert.equal(db.blog_posts[0].published_at, ORIGINAL_DATE);
  assert.equal(db.blog_posts[0].status, 'published');
});

test('publication date: a never-published draft gets a date when first published, then keeps it', async () => {
  const first = await (await patch('p2', { status: 'published' })).json();
  assert.ok(first.publishedAt);
  await new Promise((r) => setTimeout(r, 5));
  const second = await (await patch('p2', { content: 'More', status: 'published' })).json();
  assert.equal(second.publishedAt, first.publishedAt);
});

test('excerpt can be cleared; empty title is refused', async () => {
  await patch('p1', { excerpt: '' });
  assert.equal(db.blog_posts[0].excerpt, null);
  const r = await patch('p1', { title: '   ' });
  assert.equal(r.status, 400);
});

test('expectedHash: matching text updates; text changed since loading returns 409 and writes nothing', async () => {
  const before = { title: 'How to Prepare', excerpt: 'Old excerpt', content: 'Body one' };
  let r = await patch('p1', { title: 'T2', excerpt: 'E2', content: 'C2', expectedHash: 'not-the-hash' });
  assert.equal(r.status, 409);
  assert.equal(db.blog_posts[0].title, 'How to Prepare');
  const updatedAtBefore = db.blog_posts[0].updated_at;
  assert.equal(updatedAtBefore, '2026-10-29T14:00:00.000Z');

  r = await patch('p1', { title: 'T2', excerpt: 'E2', content: 'C2', expectedHash: contentHash(before) });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual(
    { id: body.id, slug: body.slug, status: body.status, publishedAt: body.publishedAt, imageUrl: body.imageUrl },
    { id: 'p1', slug: 'how-to-prepare', status: 'published', publishedAt: ORIGINAL_DATE, imageUrl: null },
  );
});

test('conflict check is atomic: an edit landing after the hash check is not overwritten (409)', async () => {
  const before = { title: 'How to Prepare', excerpt: 'Old excerpt', content: 'Body one' };
  // The concurrent writer changes the text and, like every writer, updated_at.
  afterRead = () => Object.assign(db.blog_posts[0], { content: 'Concurrent edit', updated_at: '2026-12-15T09:00:00.000Z' });
  const r = await patch('p1', { title: 'T2', excerpt: 'E2', content: 'C2', expectedHash: contentHash(before) });
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /changed since it was loaded/);
  assert.equal(db.blog_posts[0].content, 'Concurrent edit');
  assert.equal(db.blog_posts[0].title, 'How to Prepare');
});

test('editor saves without a hash are also protected from a concurrent edit (409)', async () => {
  afterRead = () => Object.assign(db.blog_posts[0], { image_url: 'https://x/other.webp', updated_at: '2026-12-15T09:00:00.000Z' });
  const r = await patch('p1', { content: 'Mine' });
  assert.equal(r.status, 409);
  assert.equal(db.blog_posts[0].content, 'Body one');
  assert.equal(db.blog_posts[0].image_url, 'https://x/other.webp');
});

test('rows with no updated_at yet can still be updated (compared with IS NULL)', async () => {
  db.blog_posts[1].updated_at = null;
  const r = await patch('p2', { content: 'New' });
  assert.equal(r.status, 200);
  assert.ok(db.blog_posts[1].updated_at);
});

test('PATCH on a missing post is 404', async () => {
  assert.equal((await patch('nope', { title: 'x' })).status, 404);
});

test('contentHash treats null and empty excerpt the same and is stable', () => {
  assert.equal(contentHash({ title: 'a', excerpt: null, content: 'c' }), contentHash({ title: 'a', excerpt: '', content: 'c' }));
  assert.match(contentHash({ title: 'a', excerpt: 'b', content: 'c' }), /^[0-9a-f]{64}$/);
});
