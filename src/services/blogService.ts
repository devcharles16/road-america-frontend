
import { API_BASE_URL } from "../config/api";
import { getAccessTokenOrThrow } from "./apiClient";
import { supabase } from "../lib/supabaseClient";

export type BlogStatus = "draft" | "published";

export type BlogPost = {
  id: string;
  slug: string;
  title: string;
  excerpt?: string | null;
  content: string;
  status: BlogStatus;
  imageUrl?: string | null;
  imageAlt?: string | null;
  publishedAt?: string | null;
  createdAt: string;
  updatedAt: string;
};

export class BlogApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "BlogApiError";
    this.status = status;
  }
}

// Server errors arrive as {"error": "..."}; show that sentence directly.
export function apiErrorMessage(status: number, text: string, fallback: string): string {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.error === "string" && parsed.error) return parsed.error;
  } catch {
    // not JSON
  }
  return `${fallback} (error ${status})`;
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new BlogApiError(res.status, apiErrorMessage(res.status, text, res.statusText || "Request failed"));
  }
  return res.json() as Promise<T>;
}

// PUBLIC
const LIST_COLUMNS =
  "id, slug, title, excerpt, status, imageUrl:image_url, publishedAt:published_at, createdAt:created_at, updatedAt:updated_at";

// True when the database doesn't have blog_posts.image_alt yet (before
// blog_images_setup.sql has been run).
export function isMissingImageAltColumn(error: { message?: string } | null): boolean {
  return Boolean(error && /image_alt/.test(String(error.message || "")));
}

export async function fetchPublishedPosts(): Promise<BlogPost[]> {
  const query = (columns: string) =>
    supabase
      .from("blog_posts")
      .select(columns)
      .eq("status", "published")
      .order("published_at", { ascending: false });

  let { data, error } = await query(`${LIST_COLUMNS}, imageAlt:image_alt`);
  if (isMissingImageAltColumn(error)) {
    ({ data, error } = await query(LIST_COLUMNS));
  }

  if (error) {
    console.error("Error fetching posts:", error);
    throw new Error(error.message);
  }

  // Cast to BlogPost[] but keeping content empty to save bandwidth
  // The list view doesn't need the full content body
  return (data || []).map((post: any) => ({
    ...post,
    content: "", // satisfy the type definition
  })) as BlogPost[];
}

export async function fetchPostBySlug(
  slug: string
): Promise<BlogPost | null> {
  const res = await fetch(`${API_BASE_URL}/api/blog/${slug}`);
  if (res.status === 404) return null;
  return handleResponse<BlogPost>(res);
}

// ADMIN
export async function adminListPosts(): Promise<BlogPost[]> {
  const token = await getAccessTokenOrThrow();
  const res = await fetch(`${API_BASE_URL}/api/admin/blog`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
    cache: "no-store",
  });

  return handleResponse<BlogPost[]>(res);
}

type BlogInput = {
  title: string;
  slug?: string;
  excerpt?: string | null;
  content: string;
  status: BlogStatus;
  imageUrl?: string | null;
  imageAlt?: string | null;
};

// PATCH body: only the fields being changed. null clears excerpt/image/alt.
// expectedHash makes the server refuse (409) if the text changed meanwhile.
export type BlogUpdate = Partial<BlogInput> & { expectedHash?: string };

export async function adminCreatePost(input: BlogInput): Promise<BlogPost> {
  const token = await getAccessTokenOrThrow();
  const res = await fetch(`${API_BASE_URL}/api/admin/blog`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(input),
  });

  return handleResponse<BlogPost>(res);
}

export async function adminUpdatePost(
  id: string,
  input: BlogUpdate
): Promise<BlogPost> {
  const token = await getAccessTokenOrThrow();
  const res = await fetch(`${API_BASE_URL}/api/admin/blog/${id}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(input),
  });

  return handleResponse<BlogPost>(res);
}

export async function adminDeletePost(id: string): Promise<void> {
  const token = await getAccessTokenOrThrow();
  const res = await fetch(`${API_BASE_URL}/api/admin/blog/${id}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!res.ok && res.status !== 204) {
    const text = await res.text().catch(() => "");
    throw new BlogApiError(res.status, apiErrorMessage(res.status, text, "Delete failed"));
  }
}

export type UploadedImage = { url: string; path: string; bytes: number; contentType: string };

// Uploads one image through the admin API; the server checks it and stores it
// in the public blog-images bucket. XHR is used so the editor can show progress.
export async function adminUploadImage(
  file: Blob,
  onProgress?: (fraction: number) => void
): Promise<UploadedImage> {
  const token = await getAccessTokenOrThrow();
  return new Promise<UploadedImage>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE_URL}/api/admin/blog/images`);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status === 201) {
        try {
          resolve(JSON.parse(xhr.responseText) as UploadedImage);
        } catch {
          reject(new BlogApiError(xhr.status, "The upload finished, but the server's reply couldn't be read."));
        }
        return;
      }
      reject(new BlogApiError(xhr.status, apiErrorMessage(xhr.status, xhr.responseText, "Upload failed")));
    };
    xhr.onerror = () =>
      reject(new BlogApiError(0, "Upload failed: the server couldn't be reached. Check your connection and try again."));
    xhr.send(file);
  });
}
