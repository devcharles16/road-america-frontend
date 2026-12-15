// Pure helpers for the admin blog editor (kept free of React/Supabase so they
// can be unit tested).

export type EditorForm = {
  title: string;
  slug: string;
  excerpt: string;
  content: string;
  status: "draft" | "published";
  imageUrl: string;
  imageAlt: string;
};

type Original = {
  title: string;
  slug: string;
  excerpt?: string | null;
  content: string;
  status: "draft" | "published";
  imageUrl?: string | null;
  imageAlt?: string | null;
};

export type PostChanges = {
  title?: string;
  slug?: string;
  excerpt?: string | null;
  content?: string;
  status?: "draft" | "published";
  imageUrl?: string | null;
  imageAlt?: string | null;
};

const blankToNull = (s: string) => (s.trim() === "" ? null : s);

// Only the fields that actually changed are sent, so saving a text edit can
// never clear an image, change a URL or touch the publication status.
export function buildPostChanges(original: Original, form: EditorForm): PostChanges {
  const changes: PostChanges = {};
  if (form.title !== original.title) changes.title = form.title;
  if (form.slug.trim() && form.slug !== original.slug) changes.slug = form.slug;
  if (blankToNull(form.excerpt) !== (original.excerpt ?? null)) changes.excerpt = blankToNull(form.excerpt);
  if (form.content !== original.content) changes.content = form.content;
  if (form.status !== original.status) changes.status = form.status;
  const imageUrl = blankToNull(form.imageUrl);
  if (imageUrl !== (original.imageUrl ?? null)) changes.imageUrl = imageUrl;
  const imageAlt = imageUrl ? blankToNull(form.imageAlt.trim()) : null;
  if (imageAlt !== (original.imageAlt ?? null)) changes.imageAlt = imageAlt;
  return changes;
}

// Markdown for an inline image. Brackets in alt text would break the syntax.
export function inlineImageMarkdown(url: string, alt: string): string {
  const safeAlt = alt.replace(/[[\]\n\r]/g, " ").replace(/\s+/g, " ").trim();
  return `![${safeAlt}](${url})`;
}

// Inserts text at the cursor position (or the end) on its own paragraph.
export function insertAt(content: string, position: number | null, snippet: string): string {
  const at = position == null || position < 0 || position > content.length ? content.length : position;
  const before = content.slice(0, at);
  const after = content.slice(at);
  const lead = before === "" ? "" : before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const tail = after === "" ? "\n" : after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
  return `${before}${lead}${snippet}${tail}${after}`;
}

export const ACCEPTED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_WIDTH = 1600;

// Target size after resizing, keeping the aspect ratio.
export function scaledSize(width: number, height: number, maxWidth = MAX_IMAGE_WIDTH) {
  if (width <= maxWidth) return { width, height };
  return { width: maxWidth, height: Math.round((height * maxWidth) / width) };
}

export function describeBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
