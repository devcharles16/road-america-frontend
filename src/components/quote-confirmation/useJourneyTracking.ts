import { useCallback, useEffect, useMemo, useRef } from "react";
import { API_BASE_URL } from "../../config/api";
import { createJourneyClient } from "../../lib/journey";
import { waitBucket, type ScreenState } from "../../lib/quoteStatusPolling";
import { optionsId, summaryId } from "../../lib/quoteConfirmationIds";
import type { QuoteCreated } from "../../services/shipmentsService";

const PRICES_VISIBLE_MS = 1000;

/**
 * Journey analytics for the confirmation screen. Records what the customer
 * actually saw and did:
 *   confirmation_shown, prices_viewed (price cards on screen for 1 s with
 *   the tab visible), review_shown, timeout_shown, error_shown, page_left /
 *   page_returned (tab hidden / visible again, with the waiting-time
 *   interval), screen_closed, book_clicked, continue_clicked.
 * Leaving or closing is recorded as a departure, never as abandonment
 * (abandonment is measured server-side over an observation period).
 */
export function useJourneyTracking(quote: QuoteCreated, screen: ScreenState, headingId: string) {
  const client = useMemo(() => createJourneyClient(quote.statusToken, { endpoint: `${API_BASE_URL}/api/journey/events` }), [quote.statusToken]);
  const screenRef = useRef(screen);
  const hiddenAt = useRef<number | null>(null);
  const elapsedS = useCallback(() => Math.max(0, Math.round((Date.now() - quote.submittedAt) / 1000)), [quote.submittedAt]);

  useEffect(() => {
    screenRef.current = screen;
  }, [screen]);

  useEffect(() => {
    client.track("confirmation_shown", { has_status: Boolean(quote.statusToken) }, { once: true });
  }, [client, quote.statusToken]);

  useEffect(() => {
    if (screen === "review") client.track("review_shown", {}, { once: true });
    if (screen === "timeout") client.track("timeout_shown", {}, { once: true });
    if (screen === "error") client.track("error_shown");
  }, [client, screen]);

  // Price exposure. Each target counts once it has been at least half on
  // screen, in a visible tab, for 1 s:
  //   price_summary_viewed: the compact Silver/Gold comparison (small screens)
  //   package_card_viewed:  a detailed card, per package
  //   prices_viewed:        any of them (the first price the customer saw)
  // Targets are observed one by one: on a phone the stacked cards are taller
  // than the screen, so the whole list is rarely half visible at once.
  useEffect(() => {
    if (screen !== "approved") return;
    const summary = document.getElementById(summaryId(headingId));
    const cardsEl = document.getElementById(optionsId(headingId));
    const cards = cardsEl ? Array.from(cardsEl.querySelectorAll<HTMLElement>("section[data-package]")) : [];
    const targets: HTMLElement[] = [...(summary ? [summary] : []), ...cards];
    const timers = new Map<Element, ReturnType<typeof setTimeout>>();
    const visible = new Set<Element>();
    const record = (el: Element) => {
      const elapsed = elapsedS();
      if (el === summary) {
        client.track("price_summary_viewed", { options: cards.length || undefined, elapsed_s: elapsed }, { once: true });
        client.track("prices_viewed", { options: cards.length || undefined, elapsed_s: elapsed }, { once: true });
        return;
      }
      const pkg = (el as HTMLElement).dataset.package;
      if (pkg !== "silver" && pkg !== "gold") return;
      client.track("package_card_viewed", { package: pkg, elapsed_s: elapsed }, { once: true, onceKey: `package_card_viewed:${pkg}` });
      client.track("prices_viewed", { options: cards.length || undefined, elapsed_s: elapsed }, { once: true });
    };
    const arm = (el: Element) => {
      if (timers.has(el) || !visible.has(el) || document.hidden) return;
      timers.set(el, setTimeout(() => { timers.delete(el); record(el); }, PRICES_VISIBLE_MS));
    };
    const disarm = (el: Element) => {
      const t = timers.get(el);
      if (t) clearTimeout(t);
      timers.delete(el);
    };
    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      // Each callback lists only the targets whose visibility changed.
      observer = new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (e.isIntersecting && e.intersectionRatio >= 0.5) { visible.add(e.target); arm(e.target); }
          else { visible.delete(e.target); disarm(e.target); }
        }
      }, { threshold: [0, 0.5] });
      for (const t of targets) observer.observe(t);
    } else {
      // No observer support: the dialog fills the viewport; treat the cards as seen.
      for (const c of cards) { visible.add(c); arm(c); }
    }
    const onVisibility = () => {
      if (document.hidden) for (const t of targets) disarm(t);
      else for (const t of targets) arm(t);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      for (const t of targets) disarm(t);
      observer?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [client, elapsedS, headingId, screen]);

  // Departure and return (tab hidden / visible again, or the page closing).
  useEffect(() => {
    const left = () => {
      if (hiddenAt.current != null) return;
      hiddenAt.current = Date.now();
      client.track("page_left", { state: screenRef.current, wait_bucket: waitBucket(Date.now() - quote.submittedAt), elapsed_s: elapsedS() });
    };
    const onVisibility = () => {
      if (document.hidden) {
        left();
      } else if (hiddenAt.current != null) {
        const away = Math.round((Date.now() - hiddenAt.current) / 1000);
        hiddenAt.current = null;
        client.track("page_returned", { state: screenRef.current, away_s: away });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", left);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", left);
    };
  }, [client, elapsedS, quote.submittedAt]);

  return {
    closed: () => client.track("screen_closed", { state: screenRef.current, wait_bucket: waitBucket(Date.now() - quote.submittedAt), elapsed_s: elapsedS() }),
    bookClicked: (pkg: "silver" | "gold") => client.track("book_clicked", { package: pkg }),
    continueClicked: () => client.track("continue_clicked"),
  };
}
