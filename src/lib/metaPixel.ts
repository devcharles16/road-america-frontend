// Meta Pixel: base code plus one Lead event per saved quote.
//
// - The pixel ID comes from VITE_META_PIXEL_ID. If it is missing or not numeric, nothing loads
//   and every call here is a no-op.
// - No customer data is ever passed to Meta: no advanced matching (init gets no user data) and
//   Lead carries no parameters. The only identifier sent is the quote reference as eventID.
// - Automatic events (button-click / page-metadata detection) are switched off so the pixel
//   cannot report extra "lead-like" events on its own.
// - Nothing here throws: tracking must never interrupt quote submission.

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue?: unknown[];
  push?: unknown;
  loaded?: boolean;
  version?: string;
};

declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
  }
}

const PIXEL_SCRIPT_SRC = "https://connect.facebook.net/en_US/fbevents.js";
const SENT_KEY_PREFIX = "ra_meta_lead_sent:";

let initialized = false;
const sentThisPage = new Set<string>();

function pixelId(): string | null {
  const raw = (import.meta.env.VITE_META_PIXEL_ID as string | undefined)?.trim();
  return raw && /^\d{6,20}$/.test(raw) ? raw : null;
}

/** Install the base pixel once and record the initial PageView. Safe to call more than once. */
export function initMetaPixel(): void {
  try {
    if (initialized || typeof window === "undefined" || typeof document === "undefined") return;
    const id = pixelId();
    if (!id) return;
    initialized = true;

    // Meta's standard base-code loader (same as the snippet from Events Manager).
    if (!window.fbq) {
      const n = function (...args: unknown[]) {
        if (n.callMethod) n.callMethod(...args);
        else n.queue!.push(args);
      } as Fbq;
      if (!window._fbq) window._fbq = n;
      n.push = n;
      n.loaded = true;
      n.version = "2.0";
      n.queue = [];
      window.fbq = n;

      const script = document.createElement("script");
      script.async = true;
      script.src = PIXEL_SCRIPT_SRC;
      const first = document.getElementsByTagName("script")[0];
      if (first?.parentNode) first.parentNode.insertBefore(script, first);
      else document.head.appendChild(script);
    }

    window.fbq("set", "autoConfig", false, id); // must come before init
    window.fbq("init", id); // no user data: advanced matching stays off
    window.fbq("track", "PageView");
  } catch (err) {
    console.warn("[Meta Pixel] init skipped:", err);
  }
}

function alreadySent(ref: string): boolean {
  if (sentThisPage.has(ref)) return true;
  try {
    return window.sessionStorage.getItem(SENT_KEY_PREFIX + ref) === "1";
  } catch {
    return false;
  }
}

function markSent(ref: string): void {
  sentThisPage.add(ref);
  try {
    window.sessionStorage.setItem(SENT_KEY_PREFIX + ref, "1");
  } catch {
    // storage unavailable (private mode, blocked): the in-memory set still prevents repeats
  }
}

/**
 * Report one Lead for a quote the backend has saved. Call only after createQuote() resolved.
 * Uses the quote reference as eventID (for deduplication with a future Conversions API event)
 * and sends it at most once per reference per browser session.
 */
export function trackQuoteLead(referenceId: string | null | undefined): void {
  try {
    const ref = typeof referenceId === "string" ? referenceId.trim() : "";
    if (!ref || !initialized || typeof window.fbq !== "function") return;
    if (alreadySent(ref)) return;
    markSent(ref);
    window.fbq("track", "Lead", {}, { eventID: ref });
  } catch (err) {
    console.warn("[Meta Pixel] Lead not sent:", err);
  }
}
