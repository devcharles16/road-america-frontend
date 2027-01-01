// Browser-tab / search-result title for a page. Pure; exported for tests.
//
// Appends the brand once. Titles that already name the brand (for example
// every route page's seoTitle, "Miami to New York Car Shipping | Road America
// Auto Transport") are used as they are, so the brand is never doubled.

export const BRAND_NAME = "Road America Auto Transport";

export function formatPageTitle(title: string, tabTitle?: string, brand: string = BRAND_NAME): string {
  if (tabTitle && tabTitle.trim()) return tabTitle.trim();
  const t = (title ?? "").trim();
  if (!t) return brand;
  return t.toLowerCase().includes(brand.toLowerCase()) ? t : `${t} | ${brand}`;
}
