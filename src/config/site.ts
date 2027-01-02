// src/config/site.ts
//
// The production site's public URL: the one host search engines should index.
// www.roadamericatransport.com 301-redirects here. Used for canonical tags,
// Open Graph URLs, structured data and the build-time sitemap, so a page
// served from a Netlify deploy preview (or any other host) still names the
// production URL as canonical. Deliberately a constant, not an environment
// variable: previews must never canonicalize to themselves.
export const SITE_URL = "https://roadamericatransport.com";

/** Absolute production URL for a path ("/quote") or an already-absolute URL (returned as is). */
export function absoluteSiteUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return `${SITE_URL}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}
