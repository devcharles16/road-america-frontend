// Revision packs: a reviewed set of article text corrections, applied from
// Admin → Blog → "Apply article corrections". Each entry names the article
// (id + slug), the exact text it must currently have ("before"), and the
// corrected text ("after"). Only title, excerpt and content are ever changed.
//
// A backup downloaded before applying is itself a revision pack that turns the
// articles back into their current text, so recovery uses the same screen.

export const PACK_FORMAT = "road-america-blog-revisions";

export type RevisionText = { title: string; excerpt: string | null; content: string };
export type RevisionEntry = { id: string; slug: string; before: RevisionText; after: RevisionText };
export type RevisionPack = {
  format: typeof PACK_FORMAT;
  version: 1;
  kind?: "corrections" | "restore";
  description?: string;
  createdAt?: string;
  posts: RevisionEntry[];
  // Present in backups: the full article records as they were when downloaded.
  snapshot?: unknown[];
};

export type LivePost = {
  id: string;
  slug: string;
  title: string;
  excerpt?: string | null;
  content: string;
  status: string;
  imageUrl?: string | null;
  imageAlt?: string | null;
  publishedAt?: string | null;
};

export type EntryState = "ready" | "applied" | "changed" | "missing" | "slug-mismatch";
export type PlanItem = { entry: RevisionEntry; live: LivePost | null; state: EntryState };

const norm = (s: string | null | undefined) => s ?? "";

export function textOf(p: { title: string; excerpt?: string | null; content: string }): RevisionText {
  return { title: p.title, excerpt: p.excerpt ?? null, content: p.content };
}

export function sameText(a: RevisionText, b: RevisionText): boolean {
  return a.title === b.title && norm(a.excerpt) === norm(b.excerpt) && a.content === b.content;
}

function isText(v: unknown): v is RevisionText {
  const t = v as RevisionText;
  return (
    !!t &&
    typeof t.title === "string" &&
    t.title.trim() !== "" &&
    typeof t.content === "string" &&
    (t.excerpt === null || t.excerpt === undefined || typeof t.excerpt === "string")
  );
}

// Validates an uploaded file's JSON. Throws an Error with a readable message.
export function parseRevisionPack(raw: unknown): RevisionPack {
  const p = raw as RevisionPack;
  if (!p || typeof p !== "object" || p.format !== PACK_FORMAT || p.version !== 1) {
    throw new Error("This file isn't a Road America blog revision pack.");
  }
  if (!Array.isArray(p.posts) || p.posts.length === 0) {
    throw new Error("The revision pack has no articles.");
  }
  const ids = new Set<string>();
  p.posts.forEach((e, i) => {
    if (!e || typeof e.id !== "string" || !e.id || typeof e.slug !== "string" || !e.slug) {
      throw new Error(`Entry ${i + 1} is missing its article id or URL slug.`);
    }
    if (!isText(e.before) || !isText(e.after)) {
      throw new Error(`Entry ${i + 1} (${e.slug}) needs a title and content for both "before" and "after".`);
    }
    if (ids.has(e.id)) throw new Error(`Article ${e.slug} appears twice in the pack.`);
    ids.add(e.id);
  });
  return p;
}

// Compares every entry with the live article. Nothing may be applied unless
// every entry is "ready" (live text equals "before") or "applied" (already
// equals "after"); anything else means the article changed and needs review.
export function planRevisionPack(pack: RevisionPack, live: LivePost[]): PlanItem[] {
  const byId = new Map(live.map((p) => [p.id, p]));
  return pack.posts.map((entry) => {
    const post = byId.get(entry.id) ?? null;
    if (!post) return { entry, live: null, state: "missing" as const };
    if (post.slug !== entry.slug) return { entry, live: post, state: "slug-mismatch" as const };
    const current = textOf(post);
    if (sameText(current, entry.after)) return { entry, live: post, state: "applied" as const };
    if (sameText(current, entry.before)) return { entry, live: post, state: "ready" as const };
    return { entry, live: post, state: "changed" as const };
  });
}

export function planIsApplicable(plan: PlanItem[]): boolean {
  return plan.length > 0 && plan.every((i) => i.state === "ready" || i.state === "applied");
}

// Checks the server's reply after an update: the text is the corrected text and
// nothing else about the article moved.
export function verifyUpdate(before: LivePost, result: LivePost, expected: RevisionText): string[] {
  const problems: string[] = [];
  const keep: (keyof LivePost)[] = ["id", "slug", "status", "publishedAt", "imageUrl", "imageAlt"];
  for (const k of keep) {
    if ((before[k] ?? null) !== (result[k] ?? null)) {
      problems.push(`${k} changed from ${JSON.stringify(before[k] ?? null)} to ${JSON.stringify(result[k] ?? null)}`);
    }
  }
  if (!sameText(textOf(result), expected)) problems.push("saved text doesn't match the corrected text");
  return problems;
}

// Must match contentHash() in server/routes/blogRouter.js.
export async function contentHash(t: RevisionText): Promise<string> {
  const data = new TextEncoder().encode([t.title, norm(t.excerpt), t.content].join("\u0000"));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// A backup that, when imported, puts every article in the pack back to the
// text it has right now. Includes the full records for reference.
export function buildRestorePack(plan: PlanItem[], createdAt: string): RevisionPack {
  return {
    format: PACK_FORMAT,
    version: 1,
    kind: "restore",
    description: `Backup taken ${createdAt}. Import this file to put these articles back to this text.`,
    createdAt,
    posts: plan
      .filter((i) => i.live)
      .map((i) => ({ id: i.entry.id, slug: i.entry.slug, before: i.entry.after, after: textOf(i.live as LivePost) })),
    snapshot: plan.map((i) => i.live).filter(Boolean),
  };
}

export type ApplyResult = {
  updated: string[];
  skipped: string[];
  failed: { slug: string; reason: string } | null;
  remaining: string[];
};

// Applies "ready" entries one at a time. Stops at the first failure; never
// retries. Each request sends only title, excerpt and content, plus the hash
// of the text it expects to replace.
export async function applyRevisionPlan(
  plan: PlanItem[],
  update: (id: string, body: RevisionText & { expectedHash: string }) => Promise<LivePost>,
  onStep?: (slug: string, status: "updating" | "updated" | "skipped" | "failed") => void
): Promise<ApplyResult> {
  const result: ApplyResult = { updated: [], skipped: [], failed: null, remaining: [] };
  for (let i = 0; i < plan.length; i++) {
    const item = plan[i];
    const slug = item.entry.slug;
    if (item.state === "applied") {
      result.skipped.push(slug);
      onStep?.(slug, "skipped");
      continue;
    }
    if (item.state !== "ready" || !item.live) {
      result.failed = { slug, reason: `not ready (${item.state})` };
      result.remaining = plan.slice(i + 1).filter((p) => p.state !== "applied").map((p) => p.entry.slug);
      onStep?.(slug, "failed");
      return result;
    }
    onStep?.(slug, "updating");
    try {
      const expectedHash = await contentHash(item.entry.before);
      const { title, excerpt, content } = item.entry.after;
      const saved = await update(item.entry.id, { title, excerpt, content, expectedHash });
      const problems = verifyUpdate(item.live, saved, item.entry.after);
      if (problems.length) throw new Error(problems.join("; "));
      result.updated.push(slug);
      onStep?.(slug, "updated");
    } catch (err) {
      result.failed = { slug, reason: err instanceof Error ? err.message : String(err) };
      result.remaining = plan.slice(i + 1).filter((p) => p.state !== "applied").map((p) => p.entry.slug);
      onStep?.(slug, "failed");
      return result;
    }
  }
  return result;
}
