// Route pages, titles, sitemap host and /quote route prefill.
// Run: npm run test:routes
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { canonicalRoutePath, getAllRoutes, getRouteBySlug, resolveRouteSlug } from "../../src/data/routesData.ts";
import { formatPageTitle } from "../../src/lib/pageTitle.ts";
import { buildQuotePrefillSearch, cleanCity, parseRoutePrefill } from "../../src/lib/routePrefill.ts";
import { buildAttribution } from "../../src/lib/attribution.ts";

const root = new URL("../../", import.meta.url);
const read = (p: string) => fs.readFileSync(new URL(p, root), "utf8");

// ---------- route lookup ----------

test("every route resolves at its exact slug and canonical path", () => {
  const routes = getAllRoutes();
  assert.equal(routes.length, 15);
  for (const r of routes) {
    const hit = resolveRouteSlug(r.slug);
    assert.equal(hit.kind, "found");
    assert.equal(canonicalRoutePath(r), `/car-shipping-routes/${r.slug}`);
  }
});

test("partial, prefixed and unknown slugs are not found (no loose matching)", () => {
  for (const s of ["miami", "to-miami", "i", "york", "auto-transport-miami-to-new-york",
    "car-shipping-routes/miami-to-new-york", "/miami-to-new-york", "miami-to-new-york ", "not-a-route", ""]) {
    assert.equal(resolveRouteSlug(s).kind, "not_found", s);
  }
  assert.equal(resolveRouteSlug(undefined).kind, "not_found");
});

test("inherited object keys are never treated as routes", () => {
  for (const s of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
    assert.equal(getRouteBySlug(s), undefined, s);
    assert.equal(resolveRouteSlug(s).kind, "not_found", s);
  }
});

test("a different-case spelling of a real slug redirects to the canonical path", () => {
  assert.deepEqual(resolveRouteSlug("Miami-To-New-York"), { kind: "redirect", to: "/car-shipping-routes/miami-to-new-york" });
  assert.deepEqual(resolveRouteSlug("MIAMI-TO-NEW-YORK"), { kind: "redirect", to: "/car-shipping-routes/miami-to-new-york" });
});

test("legacy paths are unique and each maps to one canonical route", () => {
  const legacy = getAllRoutes().map((r) => r.legacyPath);
  assert.equal(new Set(legacy).size, legacy.length);
  for (const r of getAllRoutes()) assert.equal(r.legacyPath, `/auto-transport-${r.slug}`);
});

test("App.tsx sends legacy paths to a redirect, not a second copy of the page", () => {
  const app = read("src/App.tsx");
  assert.match(app, /path=\{route\.legacyPath\} element=\{<LegacyRouteRedirect to=\{canonicalRoutePath\(route\)\} \/>\}/);
  assert.doesNotMatch(app, /<RoutePage routeId=/);
});

test("the not-found view is marked noindex", () => {
  assert.match(read("src/pages/RoutePage.tsx"), /<meta name="robots" content="noindex, follow" \/>/);
});

// ---------- titles ----------

test("page titles carry the brand exactly once", () => {
  for (const r of getAllRoutes()) {
    const t = formatPageTitle(r.seoTitle);
    assert.equal(t, r.seoTitle);
    assert.equal(t.split("Road America Auto Transport").length - 1, 1, t);
  }
  assert.equal(formatPageTitle("Get A Quote"), "Get A Quote | Road America Auto Transport");
  assert.equal(formatPageTitle("Anything", "Custom Tab Title"), "Custom Tab Title");
  assert.equal(formatPageTitle("  "), "Road America Auto Transport");
});

// ---------- host alignment ----------

test("sitemap generator, fallback sitemap, robots.txt and blog use https://roadamericatransport.com", () => {
  assert.match(read("vite.config.ts"), /const SITE_URL = 'https:\/\/roadamericatransport\.com'/);
  assert.match(read("public/robots.txt"), /^Sitemap: https:\/\/roadamericatransport\.com\/sitemap\.xml$/m);
  assert.match(read("src/pages/BlogPostPage.tsx"), /const SITE_URL = "https:\/\/roadamericatransport\.com"/);
  for (const f of ["vite.config.ts", "public/robots.txt", "public/sitemap.xml", "src/pages/BlogPostPage.tsx",
    "src/pages/RoutePage.tsx", "src/pages/CarShippingRoutesIndexPage.tsx"]) {
    assert.doesNotMatch(read(f), /https:\/\/www\.roadamericatransport\.com/, f);
  }
  const fallback = read("public/sitemap.xml");
  for (const r of getAllRoutes()) assert.ok(fallback.includes(`<loc>https://roadamericatransport.com/car-shipping-routes/${r.slug}</loc>`), r.slug);
});

// ---------- /quote route prefill ----------

test("a full prefill link fills all four route fields", () => {
  assert.deepEqual(
    parseRoutePrefill("?pickup_city=Miami&pickup_state=FL&delivery_city=New%20York&delivery_state=ny&utm_source=partner"),
    { pickupCity: "Miami", pickupState: "FL", deliveryCity: "New York", deliveryState: "NY" },
  );
});

test("city names with accents, periods, apostrophes and hyphens are accepted", () => {
  for (const c of ["St. Louis", "Coeur d'Alene", "Winston-Salem", "Cañon City", "O’Fallon", "Charlotte Amalie"]) {
    assert.equal(cleanCity(c), c, c);
  }
  assert.equal(cleanCity("  New    York  "), "New York");
});

test("unusable values are dropped one by one, never passed through", () => {
  assert.deepEqual(parseRoutePrefill("?pickup_city=<script>alert(1)</script>&pickup_state=FL"), { pickupState: "FL" });
  assert.deepEqual(parseRoutePrefill("?pickup_city=Miami&pickup_state=ZZ"), { pickupCity: "Miami" });
  assert.deepEqual(parseRoutePrefill("?delivery_city=https://evil.example&delivery_state=TX"), { deliveryState: "TX" });
  assert.deepEqual(parseRoutePrefill("?delivery_city=" + "a".repeat(61)), {});
  assert.deepEqual(parseRoutePrefill("?pickup_city=123 Main St"), {});
  assert.deepEqual(parseRoutePrefill("?pickup_city=-Miami"), {});
  assert.deepEqual(parseRoutePrefill(""), {});
  assert.deepEqual(parseRoutePrefill("?utm_source=partner"), {});
});

test("only the form's own state codes are accepted (includes VI and DC)", () => {
  assert.deepEqual(parseRoutePrefill("?pickup_state=vi&delivery_state=DC"), { pickupState: "VI", deliveryState: "DC" });
  assert.deepEqual(parseRoutePrefill("?pickup_state=Florida"), {});
});

test("buildQuotePrefillSearch round-trips and keeps extra tags", () => {
  const route = { pickupCity: "Miami", pickupState: "FL", deliveryCity: "New York", deliveryState: "NY" };
  const search = buildQuotePrefillSearch(route, { utm_source: "partner-brand", utm_campaign: "miami-to-new-york" });
  assert.deepEqual(parseRoutePrefill(search), route);
  const params = new URLSearchParams(search);
  assert.equal(params.get("utm_source"), "partner-brand");
  assert.equal(params.get("utm_campaign"), "miami-to-new-york");
});

test("the shared form's submit code is untouched: prefill only changes starting values", () => {
  const form = read("src/components/HomeQuoteForm.tsx");
  assert.match(form, /useState<FormState>\(\(\) => \(\{ \.\.\.DEFAULT_FORM, \.\.\.initialRoute \}\)\)/);
  assert.match(form, /const created = await createQuote\(\{/);
  assert.match(read("src/pages/QuotePage.tsx"), /canonical="\/quote"/);
});

// ---------- attribution from a partner link ----------

test("a first visit from a partner link records source, campaign, landing path and referrer", () => {
  const a = buildAttribution(
    "https://roadamericatransport.com/quote?pickup_city=Miami&pickup_state=FL&utm_source=partner-brand&utm_medium=referral&utm_campaign=miami-to-new-york",
    "https://www.partner-brand.example/routes/miami-to-new-york",
  );
  assert.equal(a.utm_source, "partner-brand");
  assert.equal(a.utm_medium, "referral");
  assert.equal(a.utm_campaign, "miami-to-new-york");
  assert.equal(a.landing_path, "/quote");
  assert.equal(a.referrer_host, "partner-brand.example");
});

test("a legacy route URL's UTM tags are recorded before the in-app redirect", () => {
  // captureAttribution runs in main.tsx before React renders, so it sees the original URL.
  const a = buildAttribution("https://roadamericatransport.com/auto-transport-miami-to-new-york?utm_source=x", "");
  assert.equal(a.landing_path, "/auto-transport-miami-to-new-york");
  assert.equal(a.utm_source, "x");
});

test("a returning visitor keeps the stored first touch: partner tags on a later visit are not sent", async () => {
  const store = new Map<string, string>();
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = { window: g.window, document: g.document };
  const setPage = (href: string, referrer: string) => {
    g.window = { location: { href }, localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } };
    g.document = { referrer };
  };
  try {
    const { captureAttribution, getAttribution } = await import("../../src/lib/attribution.ts");
    setPage("https://roadamericatransport.com/?utm_source=google&utm_medium=cpc", "https://www.google.com/");
    captureAttribution(); // first visit, directly to Road America
    setPage("https://roadamericatransport.com/quote?utm_source=partner-brand&utm_campaign=miami-to-new-york", "https://partner-brand.example/");
    captureAttribution(); // later visit from the partner site
    const sent = getAttribution();
    assert.equal(sent.utm_source, "google");
    assert.equal(sent.utm_campaign, undefined);
    assert.equal(sent.referrer_host, "google.com");
    assert.equal(sent.landing_path, "/");
  } finally {
    g.window = saved.window;
    g.document = saved.document;
  }
});
