// Blog routes: public reads, admin CRUD, and admin featured/inline image upload.
//
// Moved out of index.js unchanged except for:
//  - PATCH keeps the original published_at. It is set only the first time a
//    post is published, and never reset by later edits or by re-saving the
//    status. Every update records updated_at separately.
//  - PATCH can clear the excerpt or remove the featured image (send null).
//  - Optional expectedHash on PATCH: if the post's current title/excerpt/content
//    no longer match, the update is refused with 409 instead of overwriting.
//  - Optional imageAlt (descriptive alt text) stored in blog_posts.image_alt.
//  - POST /admin/blog/images: admin-only upload. The server checks the file
//    type and size and stores it in the public "blog-images" bucket using the
//    service role, so uploads no longer depend on browser storage policies.
import express from "express";
import crypto from "node:crypto";
import supabase from "../supabaseClient.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

const router = express.Router();

export const BLOG_IMAGE_BUCKET = "blog-images";
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_ALT_LENGTH = 300;

const IMAGE_TYPES = {
  "image/jpeg": { ext: "jpg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/png": { ext: "png", magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  "image/webp": {
    ext: "webp",
    magic: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
  },
};

export function slugify(str) {
  return String(str || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function mapPostRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    content: row.content,
    status: row.status,
    imageUrl: row.image_url || null,
    imageAlt: row.image_alt || null,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Fingerprint of the editable text, used to detect edits made since a client
// last read the post. Must match src/lib/blogRevisionPack.ts.
export function contentHash({ title, excerpt, content }) {
  return crypto
    .createHash("sha256")
    .update([title ?? "", excerpt ?? "", content ?? ""].join("\u0000"), "utf8")
    .digest("hex");
}

function normalizeAlt(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim().slice(0, MAX_ALT_LENGTH);
  return s || null;
}

function isMissingAltColumn(error) {
  return Boolean(error && /image_alt/.test(String(error.message || "")));
}
const ALT_COLUMN_MESSAGE =
  "Image alt text can't be saved until the blog_posts.image_alt column is added (run blog_images_setup.sql).";

const CONFLICT_MESSAGE = "This article was changed since it was loaded. Reload it and review before saving.";

// ---------- PUBLIC ----------
router.get("/blog", async (_req, res) => {
  try {
    const { data, error } = await supabase
      .from("blog_posts")
      .select("*")
      .eq("status", "published")
      .order("published_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Error fetching blog posts:", error);
      return res.status(500).json({ error: "Failed to fetch blog posts." });
    }
    return res.json((data || []).map(mapPostRow));
  } catch (err) {
    console.error("Unexpected error in GET /api/blog:", err);
    return res.status(500).json({ error: "Unexpected error." });
  }
});

router.get("/blog/:slug", async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("blog_posts")
      .select("*")
      .eq("slug", req.params.slug)
      .eq("status", "published")
      .maybeSingle();

    if (error) {
      console.error("Error fetching blog post:", error);
      return res.status(500).json({ error: "Failed to fetch blog post." });
    }
    if (!data) return res.status(404).json({ error: "Post not found." });
    return res.json(mapPostRow(data));
  } catch (err) {
    console.error("Unexpected error in GET /api/blog/:slug:", err);
    return res.status(500).json({ error: "Unexpected error." });
  }
});

// ---------- ADMIN ----------
const adminOnly = [requireAuth, requireRole("admin")];

router.get("/admin/blog", ...adminOnly, async (_req, res) => {
  try {
    const { data, error } = await supabase
      .from("blog_posts")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Error fetching admin blog posts:", error);
      return res.status(500).json({ error: "Failed to fetch blog posts." });
    }
    return res.json((data || []).map(mapPostRow));
  } catch (err) {
    console.error("Unexpected error in GET /api/admin/blog:", err);
    return res.status(500).json({ error: "Unexpected error." });
  }
});

router.post("/admin/blog", ...adminOnly, async (req, res) => {
  const { title, slug, excerpt, content, status, imageUrl, imageAlt } = req.body || {};
  if (!title) return res.status(400).json({ error: "Title is required." });

  const safeStatus = status === "published" ? "published" : "draft";
  const now = new Date().toISOString();
  const row = {
    title,
    slug: slugify(slug || title),
    excerpt: excerpt || null,
    content: content || "",
    status: safeStatus,
    published_at: safeStatus === "published" ? now : null,
    image_url: imageUrl || null,
  };
  if (imageAlt !== undefined) row.image_alt = normalizeAlt(imageAlt);

  try {
    const { data, error } = await supabase.from("blog_posts").insert(row).select("*").single();
    if (error) {
      console.error("Error creating blog post:", error);
      if (isMissingAltColumn(error)) return res.status(500).json({ error: ALT_COLUMN_MESSAGE });
      return res.status(500).json({ error: "Failed to create blog post." });
    }
    return res.status(201).json(mapPostRow(data));
  } catch (err) {
    console.error("Unexpected error in POST /api/admin/blog:", err);
    return res.status(500).json({ error: "Unexpected error." });
  }
});

router.patch("/admin/blog/:id", ...adminOnly, async (req, res) => {
  const { id } = req.params;
  const body = req.body || {};
  const { title, slug, excerpt, content, status, imageUrl, imageAlt, expectedHash } = body;

  if (title !== undefined && !String(title).trim()) {
    return res.status(400).json({ error: "Title can't be empty." });
  }

  try {
    const { data: current, error: readError } = await supabase
      .from("blog_posts")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (readError) {
      console.error("Error reading blog post before update:", readError);
      return res.status(500).json({ error: "Failed to update blog post." });
    }
    if (!current) return res.status(404).json({ error: "Post not found." });

    if (expectedHash !== undefined && expectedHash !== contentHash(current)) {
      return res.status(409).json({ error: CONFLICT_MESSAGE });
    }

    const updates = {};
    if (title !== undefined) updates.title = title;
    if (slug !== undefined) updates.slug = slugify(slug || title || current.title);
    if (excerpt !== undefined) updates.excerpt = excerpt || null;
    if (content !== undefined) updates.content = content;
    if (status !== undefined) {
      const safeStatus = status === "published" ? "published" : "draft";
      updates.status = safeStatus;
      // Original publication date is kept forever once set; only a post that
      // has never been published gets a date when it is first published.
      if (safeStatus === "published" && !current.published_at) {
        updates.published_at = new Date().toISOString();
      }
    }
    if (imageUrl !== undefined) updates.image_url = imageUrl || null;
    if (imageAlt !== undefined) updates.image_alt = normalizeAlt(imageAlt);
    updates.updated_at = new Date().toISOString();

    // Compare-and-swap: the UPDATE only matches if the row still has the
    // updated_at value read above. Every write through this API sets a new
    // updated_at, and blog_images_setup.sql adds a trigger that does the same
    // for any other write, so an edit made between the read (and hash check)
    // and this statement makes it match nothing instead of being overwritten.
    // Postgres re-checks the WHERE clause after waiting on a concurrent
    // writer's row lock, so this is a single atomic check-and-write.
    let query = supabase.from("blog_posts").update(updates).eq("id", id);
    query = current.updated_at == null ? query.is("updated_at", null) : query.eq("updated_at", current.updated_at);
    const { data, error } = await query.select("*").maybeSingle();

    if (error) {
      console.error("Error updating blog post:", error);
      if (isMissingAltColumn(error)) return res.status(500).json({ error: ALT_COLUMN_MESSAGE });
      return res.status(500).json({ error: "Failed to update blog post." });
    }
    if (!data) return res.status(409).json({ error: CONFLICT_MESSAGE });
    return res.json(mapPostRow(data));
  } catch (err) {
    console.error("Unexpected error in PATCH /api/admin/blog/:id:", err);
    return res.status(500).json({ error: "Unexpected error." });
  }
});

router.delete("/admin/blog/:id", ...adminOnly, async (req, res) => {
  try {
    const { error } = await supabase.from("blog_posts").delete().eq("id", req.params.id);
    if (error) {
      console.error("Error deleting blog post:", error);
      return res.status(500).json({ error: "Failed to delete blog post." });
    }
    return res.status(204).send();
  } catch (err) {
    console.error("Unexpected error in DELETE /api/admin/blog/:id:", err);
    return res.status(500).json({ error: "Unexpected error." });
  }
});

// Upload one image (raw bytes, Content-Type image/jpeg|png|webp). Returns its
// public URL. Admin only; type is checked against the file's own bytes.
router.post(
  "/admin/blog/images",
  ...adminOnly,
  express.raw({ type: () => true, limit: MAX_IMAGE_BYTES + 1 }),
  async (req, res) => {
    const contentType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    const kind = IMAGE_TYPES[contentType];
    const bytes = Buffer.isBuffer(req.body) ? req.body : null;

    if (!kind) {
      return res.status(415).json({ error: "Use a JPEG, PNG or WebP image." });
    }
    if (!bytes || bytes.length === 0) {
      return res.status(400).json({ error: "The image file is empty." });
    }
    if (bytes.length > MAX_IMAGE_BYTES) {
      return res.status(413).json({ error: "The image is larger than 5 MB." });
    }
    if (!kind.magic(bytes)) {
      return res.status(415).json({ error: "The file isn't a valid JPEG, PNG or WebP image." });
    }

    const now = new Date();
    const path = `blog/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${crypto.randomUUID()}.${kind.ext}`;

    try {
      const { error } = await supabase.storage
        .from(BLOG_IMAGE_BUCKET)
        .upload(path, bytes, { contentType, cacheControl: "31536000", upsert: false });
      if (error) {
        console.error("Blog image upload failed:", error);
        const missing = /bucket not found/i.test(String(error.message || ""));
        return res.status(502).json({
          error: missing
            ? "Image storage isn't set up yet (the blog-images bucket is missing)."
            : "The image couldn't be stored. Please try again.",
        });
      }
      const { data } = supabase.storage.from(BLOG_IMAGE_BUCKET).getPublicUrl(path);
      return res.status(201).json({ url: data.publicUrl, path, bytes: bytes.length, contentType });
    } catch (err) {
      console.error("Unexpected error in POST /api/admin/blog/images:", err);
      return res.status(500).json({ error: "Unexpected error." });
    }
  }
);

// Oversized bodies rejected by express.raw get a clear message.
router.use((err, req, res, next) => {
  if (err && err.type === "entity.too.large" && req.path === "/admin/blog/images") {
    return res.status(413).json({ error: "The image is larger than 5 MB." });
  }
  return next(err);
});

export default router;
