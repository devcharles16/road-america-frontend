import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import {
  adminListPosts,
  adminCreatePost,
  adminUpdatePost,
  adminDeletePost,
  type BlogPost,
  type BlogStatus,
} from "../services/blogService";
import BlogImageUpload from "../components/admin/BlogImageUpload";
import BlogCorrectionsPanel from "../components/admin/BlogCorrectionsPanel";
import { buildPostChanges, inlineImageMarkdown, insertAt, type EditorForm } from "../lib/blogEditor";
import { contentHash, textOf } from "../lib/blogRevisionPack";

const PUBLIC_IMAGE_NOTICE =
  "Uploaded images are public: anyone with the image link can view it, even while the post is a draft or after the image is removed from the post. Don't upload anything private, such as customer documents, license plates or faces without permission.";

const emptyForm: EditorForm = {
  title: "",
  slug: "",
  excerpt: "",
  content: "",
  status: "draft" as BlogStatus,
  imageUrl: "",
  imageAlt: "",
};

const formatDate = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";

const inputClass =
  "w-full rounded-xl border border-[#172B3D]/15 bg-background-warm px-3 py-2 text-xs text-text-primary outline-none focus:border-brand-redSoft";

const AdminBlogPage = () => {
  const [posts, setPosts] = useState<BlogPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [featuredBusy, setFeaturedBusy] = useState(false);
  const [inlineBusy, setInlineBusy] = useState(false);
  const [form, setForm] = useState<EditorForm>(emptyForm);
  const [editing, setEditing] = useState<BlogPost | null>(null);
  const [inlineAlt, setInlineAlt] = useState("");
  const [showInline, setShowInline] = useState(false);
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const cursorRef = useRef<number | null>(null);
  const inlineAltRef = useRef("");
  const uploading = featuredBusy || inlineBusy;

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const data = await adminListPosts();
      setPosts(data);
      return data;
    } catch (err: any) {
      console.error(err);
      setError(
        err?.message ||
        "Failed to load blog posts. You may not have access to this area."
      );
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function resetInline() {
    setShowInline(false);
    setInlineAlt("");
    inlineAltRef.current = "";
  }

  function startNew() {
    setEditing(null);
    setForm(emptyForm);
    setNotice(null);
    resetInline();
  }

  function startEdit(post: BlogPost) {
    setEditing(post);
    setNotice(null);
    setError(null);
    resetInline();
    setForm({
      title: post.title,
      slug: post.slug,
      excerpt: post.excerpt || "",
      content: post.content,
      status: post.status,
      imageUrl: post.imageUrl || "",
      imageAlt: post.imageAlt || "",
    });
  }

  const onFeaturedUploaded = useCallback((url: string) => {
    setForm((f) => ({ ...f, imageUrl: url }));
  }, []);

  const onInlineUploaded = useCallback((url: string) => {
    const snippet = inlineImageMarkdown(url, inlineAltRef.current);
    setForm((f) => ({ ...f, content: insertAt(f.content, cursorRef.current, snippet) }));
    setShowInline(false);
    setInlineAlt("");
    inlineAltRef.current = "";
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (uploading) return;
    if (form.imageUrl && !form.imageAlt.trim()) {
      setError("Add a short description of the featured image (alt text) before saving.");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      let savedId: string;
      if (editing) {
        const changes = buildPostChanges(editing, form);
        if (Object.keys(changes).length === 0) {
          setNotice("No changes to save.");
          return;
        }
        // Text edits carry the hash of the text this editor loaded, so another
        // admin's edit made in the meantime is refused (409), not overwritten.
        const touchesText = "title" in changes || "excerpt" in changes || "content" in changes;
        const body = touchesText ? { ...changes, expectedHash: await contentHash(textOf(editing)) } : changes;
        savedId = (await adminUpdatePost(editing.id, body)).id;
      } else {
        savedId = (
          await adminCreatePost({
            title: form.title,
            slug: form.slug || undefined,
            excerpt: form.excerpt.trim() ? form.excerpt : null,
            content: form.content,
            status: form.status,
            imageUrl: form.imageUrl || null,
            ...(form.imageUrl ? { imageAlt: form.imageAlt.trim() } : {}),
          })
        ).id;
      }
      // Reload from the server so the editor shows what was actually stored.
      const fresh = await load();
      const stored = fresh?.find((p) => p.id === savedId);
      if (stored) startEdit(stored);
      setNotice(`Saved ${formatDate(new Date().toISOString())}.`);
    } catch (err: any) {
      console.error(err);
      setError(err?.message || "Failed to save blog post.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    if (!window.confirm("Delete this post? This cannot be undone.")) return;
    try {
      await adminDeletePost(id);
      setPosts((prev) => prev.filter((p) => p.id !== id));
      if (editing?.id === id) startNew();
    } catch (err: any) {
      console.error(err);
      setError(err?.message || "Failed to delete blog post.");
    }
  }

  return (
    <section className="bg-brand-dark py-10 text-text-primary min-h-[70vh]">
      <div className="mx-auto max-w-6xl px-4">
        <div className="mb-6 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-brand-redSoft">
              Admin
            </p>
            <h1 className="mt-1 font-display text-2xl font-semibold">
              Blog Editor
            </h1>
            <p className="mt-2 text-xs text-text-primary max-w-xl">
              Create and manage blog posts that appear on the public blog page.
              Only published posts are visible to customers.
            </p>
          </div>
          <button
            onClick={startNew}
            className="self-start rounded-full border border-[#172B3D]/30 px-4 py-2 text-[11px] font-semibold text-text-primary hover:border-brand-redSoft"
          >
            + New Post
          </button>
        </div>

        <BlogCorrectionsPanel onApplied={() => { load(); startNew(); }} />

        {error && (
          <p className="mb-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
            {error}
          </p>
        )}

        <div className="grid gap-6 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          {/* Post list */}
          <div className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-4 shadow-soft-card">
            <h2 className="text-sm font-semibold mb-3">Posts</h2>
            {loading ? (
              <p className="text-xs text-text-muted">Loading posts…</p>
            ) : posts.length === 0 ? (
              <p className="text-xs text-text-muted">
                No posts yet. Use &quot;New Post&quot; to create your first
                article.
              </p>
            ) : (
              <ul className="space-y-2 text-xs">
                {posts.map((post) => (
                  <li
                    key={post.id}
                    className={`flex items-center justify-between gap-3 rounded-xl border border-[#172B3D]/10 px-3 py-2 ${editing?.id === post.id ? "bg-[#172B3D]/10" : "bg-background-warm"
                      }`}
                  >
                    {post.imageUrl ? (
                      <img src={post.imageUrl} alt="" className="h-9 w-12 flex-none rounded object-cover" loading="lazy" />
                    ) : (
                      <span className="h-9 w-12 flex-none rounded border border-dashed border-[#172B3D]/20" title="No featured image" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-text-primary truncate">
                        {post.title}
                      </p>
                      <p className="text-[10px] text-text-muted truncate">
                        {post.status.toUpperCase()} · {post.slug}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => startEdit(post)}
                        className="text-[11px] text-brand-redSoft hover:text-brand-red"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => handleDelete(post.id)}
                        className="text-[11px] text-text-muted hover:text-red-400"
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Editor */}
          <form
            onSubmit={handleSave}
            className="rounded-2xl border border-[#172B3D]/10 bg-background-warm p-4 shadow-soft-card space-y-3"
          >
            <h2 className="text-sm font-semibold mb-1">
              {editing ? "Edit Post" : "New Post"}
            </h2>
            {editing && (
              <p className="text-[10px] text-text-muted" data-testid="post-dates">
                {editing.publishedAt ? `First published ${formatDate(editing.publishedAt)}` : "Not published yet"}
                {editing.updatedAt ? ` · Last updated ${formatDate(editing.updatedAt)}` : ""}
              </p>
            )}

            <div>
              <label className="block text-[11px] text-text-primary mb-1" htmlFor="blog-title">
                Title *
              </label>
              <input
                id="blog-title"
                type="text"
                value={form.title}
                onChange={(e) =>
                  setForm((f) => ({ ...f, title: e.target.value }))
                }
                required
                className={inputClass}
              />
            </div>

            <fieldset className="space-y-2 rounded-xl border border-[#172B3D]/10 p-3">
              <legend className="px-1 text-[11px] text-text-primary">Featured image</legend>
              {form.imageUrl ? (
                <div className="space-y-2">
                  <img
                    src={form.imageUrl}
                    alt={form.imageAlt || "Featured image preview"}
                    className="aspect-[1200/630] w-full max-w-sm rounded-lg object-cover border border-[#172B3D]/15"
                    data-testid="featured-preview"
                  />
                  <div>
                    <label className="block text-[11px] text-text-primary mb-1" htmlFor="blog-image-alt">
                      Image description (alt text) *
                    </label>
                    <input
                      id="blog-image-alt"
                      type="text"
                      maxLength={300}
                      value={form.imageAlt}
                      onChange={(e) => setForm((f) => ({ ...f, imageAlt: e.target.value }))}
                      placeholder="e.g. Sedan being loaded onto an open car carrier"
                      className={inputClass}
                    />
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-text-muted">No featured image.</p>
              )}
              <div className="flex flex-wrap items-start gap-3">
                <BlogImageUpload
                  buttonLabel={form.imageUrl ? "Replace image" : "Choose image"}
                  onUploaded={onFeaturedUploaded}
                  onBusyChange={setFeaturedBusy}
                  disabled={saving}
                  testId="featured-upload"
                />
                {form.imageUrl && (
                  <button
                    type="button"
                    disabled={uploading || saving}
                    onClick={() => setForm((f) => ({ ...f, imageUrl: "", imageAlt: "" }))}
                    className="rounded-full px-3 py-1.5 text-[11px] text-text-muted hover:text-red-600 disabled:opacity-50"
                  >
                    Remove image
                  </button>
                )}
              </div>
              <p className="text-[10px] font-semibold text-text-primary" data-testid="public-image-notice">
                {PUBLIC_IMAGE_NOTICE}
              </p>
              <p className="text-[10px] text-text-supporting">
                JPEG, PNG or WebP, up to 5 MB. Best at 1200×630 or larger; big photos are resized automatically.
                {editing ? " Image changes are kept only when you save the post." : ""}
              </p>
            </fieldset>

            <div>
              <label className="block text-[11px] text-text-primary mb-1" htmlFor="blog-slug">
                Slug (optional)
              </label>
              <input
                id="blog-slug"
                type="text"
                value={form.slug}
                onChange={(e) =>
                  setForm((f) => ({ ...f, slug: e.target.value }))
                }
                placeholder="auto-generated-from-title if left blank"
                className={inputClass}
              />
              {editing?.status === "published" && form.slug !== editing.slug && (
                <p className="mt-1 text-[10px] text-red-700">Changing the URL of a published article breaks existing links to it.</p>
              )}
            </div>

            <div>
              <label className="block text-[11px] text-text-primary mb-1" htmlFor="blog-excerpt">
                Excerpt (short preview)
              </label>
              <textarea
                id="blog-excerpt"
                value={form.excerpt}
                onChange={(e) =>
                  setForm((f) => ({ ...f, excerpt: e.target.value }))
                }
                rows={2}
                className={inputClass}
              />
            </div>

            <div className="grid md:grid-cols-2 gap-6">
              {/* Left Column: Inputs */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label className="block text-[11px] text-text-primary" htmlFor="blog-content">
                    Content (Markdown)
                  </label>
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={() => {
                        cursorRef.current = contentRef.current?.selectionStart ?? null;
                        setShowInline((v) => !v);
                      }}
                      disabled={inlineBusy}
                      className="text-[11px] text-brand-redSoft hover:text-brand-red font-semibold"
                    >
                      + Insert Image
                    </button>
                    <details className="group relative">
                      <summary className="list-none cursor-pointer text-[11px] text-brand-redSoft hover:text-brand-red font-semibold">
                        Formatting Help
                      </summary>
                      <div className="absolute right-0 top-6 z-10 w-64 rounded-xl border border-[#172B3D]/10 bg-white p-4 shadow-soft-card">
                        <h4 className="mb-2 text-xs font-semibold text-text-primary">Markdown Cheatsheet</h4>
                        <ul className="space-y-2 text-[10px] text-text-primary">
                          <li className="flex justify-between"><span>Heading</span> <code className="text-brand-redSoft"># Title</code></li>
                          <li className="flex justify-between"><span>Sub-heading</span> <code className="text-brand-redSoft">## Title</code></li>
                          <li className="flex justify-between"><span>Bold</span> <code className="text-brand-redSoft">**bold**</code></li>
                          <li className="flex justify-between"><span>Italic</span> <code className="text-brand-redSoft">*italic*</code></li>
                          <li className="flex justify-between"><span>Link</span> <code className="text-brand-redSoft">[text](url)</code></li>
                          <li className="flex justify-between"><span>List</span> <code className="text-brand-redSoft">- item</code></li>
                          <li className="flex justify-between"><span>Image</span> <code className="text-brand-redSoft">![alt](url)</code></li>
                        </ul>
                      </div>
                    </details>
                  </div>
                </div>
                {(showInline || inlineBusy) && (
                  <div className="space-y-2 rounded-xl border border-[#172B3D]/10 p-3" data-testid="inline-image-panel">
                    <label className="block text-[11px] text-text-primary" htmlFor="inline-image-alt">
                      Describe the image (alt text) *
                    </label>
                    <input
                      id="inline-image-alt"
                      type="text"
                      maxLength={300}
                      value={inlineAlt}
                      onChange={(e) => {
                        setInlineAlt(e.target.value);
                        inlineAltRef.current = e.target.value;
                      }}
                      placeholder="e.g. Damage noted on the Bill of Lading at delivery"
                      className={inputClass}
                    />
                    <BlogImageUpload
                      buttonLabel="Choose image to insert"
                      onUploaded={onInlineUploaded}
                      onBusyChange={setInlineBusy}
                      disabled={!inlineAlt.trim() || saving}
                      testId="inline-upload"
                    />
                    <p className="text-[10px] font-semibold text-text-primary">{PUBLIC_IMAGE_NOTICE}</p>
                    {!inlineAlt.trim() && (
                      <p className="text-[10px] text-text-muted">Enter a description first. The image is inserted where your cursor was.</p>
                    )}
                  </div>
                )}
                <textarea
                  id="blog-content"
                  ref={contentRef}
                  value={form.content}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, content: e.target.value }))
                  }
                  rows={20}
                  className={`${inputClass} h-[600px] font-mono`}
                  placeholder="# Write your post here..."
                />
              </div>

              {/* Right Column: Preview */}
              <div className="space-y-3">
                <p className="block text-[11px] text-text-primary mb-1">
                  Live Preview
                </p>
                <div className="h-[600px] overflow-y-auto rounded-xl border border-[#172B3D]/15 bg-background-warm px-4 py-4">
                  <article className="prose prose-sm max-w-none prose-headings:font-display prose-a:text-brand-redSoft prose-img:rounded-xl">
                    <ReactMarkdown>{form.content || "*Nothing to preview yet...*"}</ReactMarkdown>
                  </article>
                </div>
              </div>
            </div>

            {notice && (
              <p className="text-[11px] font-semibold text-green-700" role="status">
                {notice}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2">
                <label className="text-[11px] text-text-primary" htmlFor="blog-status">
                  Status:
                </label>
                <select
                  id="blog-status"
                  value={form.status}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      status: e.target.value as BlogStatus,
                    }))
                  }
                  className="rounded-full border border-[#172B3D]/20 bg-background-warm/60 px-3 py-1 text-[11px] outline-none focus:border-brand-redSoft"
                >
                  <option value="draft">Draft</option>
                  <option value="published">Published</option>
                </select>
              </div>

              <div className="flex items-center gap-3">
                {uploading && <span className="text-[11px] text-text-muted">Wait for the upload to finish…</span>}
                <button
                  type="submit"
                  disabled={saving || uploading}
                  className="rounded-full bg-brand-red px-5 py-2 text-[11px] font-semibold text-white hover:bg-brand-redSoft disabled:opacity-60"
                >
                  {saving
                    ? "Saving..."
                    : editing
                      ? "Save Changes"
                      : "Create Post"}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </section>
  );
};

export default AdminBlogPage;
