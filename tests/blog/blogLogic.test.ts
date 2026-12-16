// Pure logic behind Admin → Blog: what a save sends, and the article
// corrections (revision pack) checks, apply loop and backup/restore file.
// Run: npm run test:blog
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { buildPostChanges, detectImageType, inlineImageMarkdown, insertAt, scaledSize } from "../../src/lib/blogEditor.ts";
import {
  applyRevisionPlan,
  buildRestorePack,
  contentHash,
  parseRevisionPack,
  planIsApplicable,
  planRevisionPack,
  verifyUpdate,
  PACK_FORMAT,
  type LivePost,
  type RevisionPack,
} from "../../src/lib/blogRevisionPack.ts";

const post = {
  title: "How to Prepare",
  slug: "how-to-prepare",
  excerpt: "Old",
  content: "Body",
  status: "published" as const,
  imageUrl: "https://x/blog-images/a.webp",
  imageAlt: "Car on carrier",
};
const formOf = (p: typeof post) => ({ ...p, excerpt: p.excerpt ?? "", imageUrl: p.imageUrl ?? "", imageAlt: p.imageAlt ?? "" });

test("save sends nothing when nothing changed", () => {
  assert.deepEqual(buildPostChanges(post, formOf(post)), {});
});

test("editing text never sends image, status or slug fields", () => {
  const c = buildPostChanges(post, { ...formOf(post), title: "New", content: "New body" });
  assert.deepEqual(c, { title: "New", content: "New body" });
});

test("removing the featured image sends null for image and alt", () => {
  assert.deepEqual(buildPostChanges(post, { ...formOf(post), imageUrl: "", imageAlt: "Car on carrier" }), {
    imageUrl: null,
    imageAlt: null,
  });
});

test("replacing the image and alt sends both; clearing the excerpt sends null", () => {
  const c = buildPostChanges(post, { ...formOf(post), imageUrl: "https://x/b.webp", imageAlt: " Enclosed trailer ", excerpt: "  " });
  assert.deepEqual(c, { excerpt: null, imageUrl: "https://x/b.webp", imageAlt: "Enclosed trailer" });
});

test("an empty slug field is not sent (keeps the article URL)", () => {
  assert.deepEqual(buildPostChanges(post, { ...formOf(post), slug: "" }), {});
});

test("inline image markdown keeps alt text and strips characters that break it", () => {
  assert.equal(inlineImageMarkdown("https://x/i.webp", "Bill of [Lading]\nnotes"), "![Bill of Lading notes](https://x/i.webp)");
  assert.equal(insertAt("Para one\n\nPara two", 8, "![a](u)"), "Para one\n\n![a](u)\n\nPara two");
  assert.equal(insertAt("", null, "![a](u)"), "![a](u)\n");
});

test("large images are scaled to 1600px wide keeping the ratio", () => {
  assert.deepEqual(scaledSize(4032, 3024), { width: 1600, height: 1200 });
  assert.deepEqual(scaledSize(1200, 630), { width: 1200, height: 630 });
});

// ---------- revision packs ----------
const ORIGINAL = "2026-10-29T14:00:00.000Z";
function live(id: string, slug: string, title: string, content: string, extra: Partial<LivePost> = {}): LivePost {
  return { id, slug, title, excerpt: `${title} excerpt`, content, status: "published", imageUrl: null, imageAlt: null, publishedAt: ORIGINAL, ...extra };
}
function packFor(posts: LivePost[]): RevisionPack {
  return {
    format: PACK_FORMAT,
    version: 1,
    posts: posts.map((p) => ({
      id: p.id,
      slug: p.slug,
      before: { title: p.title, excerpt: p.excerpt ?? null, content: p.content },
      after: { title: `${p.title} (fixed)`, excerpt: `${p.excerpt} fixed`, content: `${p.content} fixed` },
    })),
  };
}

test("contentHash matches the server's sha256(title NUL excerpt NUL content)", async () => {
  const t = { title: "T", excerpt: null, content: "C’s “quotes”" };
  const expected = crypto.createHash("sha256").update(["T", "", "C’s “quotes”"].join("\u0000"), "utf8").digest("hex");
  assert.equal(await contentHash(t), expected);
});

test("parseRevisionPack rejects wrong files with readable messages", () => {
  assert.throws(() => parseRevisionPack({ posts: [] }), /isn't a Road America blog revision pack/);
  assert.throws(() => parseRevisionPack({ format: PACK_FORMAT, version: 1, posts: [] }), /no articles/);
  const bad = packFor([live("a", "a", "A", "x")]);
  (bad.posts[0].after as { title: string }).title = "";
  assert.throws(() => parseRevisionPack(bad), /needs a title and content/);
  const dup = packFor([live("a", "a", "A", "x"), live("a", "b", "B", "y")]);
  assert.throws(() => parseRevisionPack(dup), /appears twice/);
});

test("plan: ready / already applied / changed / missing / slug mismatch", () => {
  const posts = [live("1", "one", "One", "a"), live("2", "two", "Two", "b"), live("3", "three", "Three", "c"), live("4", "four", "Four", "d")];
  const pack = packFor([...posts, live("5", "five", "Five", "e")]);
  const current = [
    posts[0],
    { ...posts[1], title: "Two (fixed)", excerpt: "Two excerpt fixed", content: "b fixed" },
    { ...posts[2], content: "edited by someone" },
    { ...posts[3], slug: "four-renamed" },
  ];
  const plan = planRevisionPack(pack, current);
  assert.deepEqual(plan.map((p) => p.state), ["ready", "applied", "changed", "slug-mismatch", "missing"]);
  assert.equal(planIsApplicable(plan), false);
  assert.equal(planIsApplicable(plan.slice(0, 2)), true);
});

test("apply: sequential, sends only title/excerpt/content + expected hash, verifies, skips applied", async () => {
  const posts = [live("1", "one", "One", "a"), live("2", "two", "Two", "b"), live("3", "three", "Three", "c")];
  const pack = packFor(posts);
  const current = [posts[0], { ...posts[1], title: "Two (fixed)", excerpt: "Two excerpt fixed", content: "b fixed" }, posts[2]];
  const plan = planRevisionPack(pack, current);
  const calls: { id: string; body: Record<string, unknown> }[] = [];
  const res = await applyRevisionPlan(plan, async (id, body) => {
    calls.push({ id, body });
    const p = current.find((x) => x.id === id)!;
    return { ...p, title: body.title, excerpt: body.excerpt, content: body.content };
  });
  assert.deepEqual(res, { updated: ["one", "three"], skipped: ["two"], failed: null, remaining: [] });
  assert.deepEqual(calls.map((c) => c.id), ["1", "3"]);
  for (const c of calls) assert.deepEqual(Object.keys(c.body).sort(), ["content", "excerpt", "expectedHash", "title"]);
  assert.equal(calls[0].body.expectedHash, await contentHash(pack.posts[0].before));
});

test("apply: stops at the first failure (e.g. 409), no retry, reports updated and remaining", async () => {
  const posts = [live("1", "one", "One", "a"), live("2", "two", "Two", "b"), live("3", "three", "Three", "c"), live("4", "four", "Four", "d")];
  const plan = planRevisionPack(packFor(posts), posts);
  let n = 0;
  const res = await applyRevisionPlan(plan, async (id, body) => {
    n++;
    if (id === "2") throw new Error("This article was changed since it was loaded.");
    const p = posts.find((x) => x.id === id)!;
    return { ...p, ...body };
  });
  assert.equal(n, 2);
  assert.deepEqual(res.updated, ["one"]);
  assert.deepEqual(res.failed, { slug: "two", reason: "This article was changed since it was loaded." });
  assert.deepEqual(res.remaining, ["three", "four"]);
});

test("apply: a changed publication date, image or URL in the reply is a failure", async () => {
  const posts = [live("1", "one", "One", "a"), live("2", "two", "Two", "b")];
  const plan = planRevisionPack(packFor(posts), posts);
  const res = await applyRevisionPlan(plan, async (id, body) => {
    const p = posts.find((x) => x.id === id)!;
    return { ...p, ...body, publishedAt: "2026-12-15T10:00:00.000Z" };
  });
  assert.deepEqual(res.updated, []);
  assert.match(res.failed!.reason, /publishedAt changed/);
  assert.deepEqual(res.remaining, ["two"]);
  const before = posts[0];
  assert.deepEqual(verifyUpdate(before, { ...before, imageUrl: "x" }, { title: before.title, excerpt: before.excerpt!, content: before.content }), [
    'imageUrl changed from null to "x"',
  ]);
});

test("backup file is a restore pack: importing it after applying puts the old text back", async () => {
  const posts = [live("1", "one", "One", "a"), live("2", "two", "Two", "b")];
  const pack = packFor(posts);
  const plan = planRevisionPack(pack, posts);
  const backup = parseRevisionPack(JSON.parse(JSON.stringify(buildRestorePack(plan, "2026-12-15T00:00:00Z"))));
  assert.equal(backup.kind, "restore");
  assert.equal(backup.snapshot!.length, 2);

  // After the corrections were applied, the backup plans as "ready" for every article.
  const corrected = posts.map((p, i) => ({ ...p, ...pack.posts[i].after }));
  const restorePlan = planRevisionPack(backup, corrected);
  assert.deepEqual(restorePlan.map((p) => p.state), ["ready", "ready"]);
  const res = await applyRevisionPlan(restorePlan, async (id, body) => ({ ...corrected.find((x) => x.id === id)!, ...body }));
  assert.deepEqual(res.updated, ["one", "two"]);

  // If only the first was applied before a stop, the second shows as already restored.
  const partial = [corrected[0], posts[1]];
  assert.deepEqual(planRevisionPack(backup, partial).map((p) => p.state), ["ready", "applied"]);
});

test("image type comes from the bytes: a .png holding JPEG data is treated as JPEG", () => {
  assert.equal(detectImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])), "image/jpeg");
  assert.equal(detectImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image/png");
  assert.equal(detectImageType(new Uint8Array([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP")])), "image/webp");
  assert.equal(detectImageType(new Uint8Array([...Buffer.from("GIF89a")])), null);
  assert.equal(detectImageType(new Uint8Array([...Buffer.from("<svg ")])), null);
});

test("blog_images_setup.sql: trigger body is $$-quoted and all parts are present", async () => {
  const { readFileSync } = await import("node:fs");
  const sql = readFileSync(new URL("../../blog_images_setup.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/\$\$/g) || []).length, 2, "function body must be wrapped in a pair of $$");
  assert.doesNotMatch(sql.replace(/\$\$/g, ""), /\$/, "no stray single $ quotes");
  assert.match(sql, /add column if not exists image_alt text/);
  assert.match(sql, /create trigger blog_posts_touch_updated_at\s+before update on public\.blog_posts/);
  assert.match(sql, /set search_path = ''/);
  assert.match(sql, /values \('blog-images', 'blog-images', true, 5242880/);
  assert.match(sql, /on conflict \(id\) do nothing/);
});
