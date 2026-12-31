// First-touch traffic attribution for journey analytics.
//
// Captured once per browser (kept 90 days in localStorage) on the first page
// view: the landing page path (no query string), the referring site's host
// (not the full URL), UTM campaign parameters and which ad network's click id
// was present (only its name, never its value). Sent with a new quote and
// reduced again on the server to the same allow-listed fields. No personal
// information. Every function here is safe to call anywhere: it never throws.

const KEY = "ra_attribution_v1";
const TTL_MS = 90 * 24 * 60 * 60 * 1000;
const UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;

export type Attribution = {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
  referrer_host?: string;
  landing_path?: string;
  click_id?: "google" | "meta" | "microsoft";
  first_seen_days_ago?: number;
};

type Stored = Attribution & { captured_at: number };

const clip = (v: string | null | undefined, max: number) => {
  const s = (v ?? "").trim();
  return s ? s.slice(0, max) : undefined;
};

/** Builds a first-touch record from a page URL and referrer. Pure; exported for tests. */
export function buildAttribution(pageUrl: string, referrer: string, now = Date.now()): Stored {
  const out: Stored = { captured_at: now };
  try {
    const url = new URL(pageUrl);
    for (const k of UTM) {
      const v = clip(url.searchParams.get(k), k === "utm_campaign" ? 150 : 100);
      if (v) out[k] = v;
    }
    if (url.searchParams.has("gclid") || url.searchParams.has("gbraid") || url.searchParams.has("wbraid")) out.click_id = "google";
    else if (url.searchParams.has("fbclid")) out.click_id = "meta";
    else if (url.searchParams.has("msclkid")) out.click_id = "microsoft";
    out.landing_path = clip(url.pathname, 200) || "/";
    if (referrer) {
      const ref = new URL(referrer);
      if (ref.hostname && ref.hostname !== url.hostname) out.referrer_host = clip(ref.hostname.replace(/^www\./, ""), 120);
    }
  } catch {
    /* unusable URL: keep what we have */
  }
  return out;
}

function read(): Stored | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Stored;
    if (!v || typeof v.captured_at !== "number" || Date.now() - v.captured_at > TTL_MS) return null;
    return v;
  } catch {
    return null;
  }
}

/** Records the first touch if none is stored (call once on app start). */
export function captureAttribution(): void {
  try {
    if (typeof window === "undefined" || read()) return;
    const record = buildAttribution(window.location.href, document.referrer || "");
    window.localStorage.setItem(KEY, JSON.stringify(record));
  } catch {
    /* storage blocked: attribution is simply not available */
  }
}

/** The stored first touch for a new quote, or the current page's if none is stored. */
export function getAttribution(): Attribution {
  try {
    const v = read() ?? (typeof window !== "undefined" ? buildAttribution(window.location.href, document.referrer || "") : null);
    if (!v) return {};
    const { captured_at, ...rest } = v;
    return { ...rest, first_seen_days_ago: Math.max(0, Math.floor((Date.now() - captured_at) / 86_400_000)) };
  } catch {
    return {};
  }
}
