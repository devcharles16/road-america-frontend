import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "@fontsource-variable/inter/wght.css";
import "./quoteExperience.css";
import type { QuoteCreated } from "../../services/shipmentsService";
import type { QuoteOption, QuoteStatus } from "../../services/quoteStatusService";
import type { ScreenState } from "../../lib/quoteStatusPolling";
import { formatUsd } from "../../lib/quoteStatusPolling";
import { cardId, optionsId } from "../../lib/quoteConfirmationIds";
import { CONTACT_PHONE, CONTACT_PHONE_HREF, GOLD_ONLY_NOTE, PACKAGE_COPY, WAITING_CLOSE_LABEL, screenCopy, usviRouteCopy, type Action } from "../../lib/quoteConfirmationCopy";
import {
  EXTENDED_ESTIMATE,
  EXTENDED_WAIT_S,
  USUAL_ESTIMATE,
  WAITING_STAGES,
  formatCents,
  formatElapsed,
  silverSavingsCents,
  waitingStage,
} from "../../lib/quoteExperience";
import { useQuoteStatus } from "../quote-confirmation/useQuoteStatus";
import { useJourneyTracking } from "../quote-confirmation/useJourneyTracking";
import hero768Avif from "../../assets/quote-experience/hero-768.avif";
import hero1280Avif from "../../assets/quote-experience/hero-1280.avif";
import hero2172Avif from "../../assets/quote-experience/hero-2172.avif";
import hero768Webp from "../../assets/quote-experience/hero-768.webp";
import hero1280Webp from "../../assets/quote-experience/hero-1280.webp";
import hero2172Webp from "../../assets/quote-experience/hero-2172.webp";
import logo200Avif from "../../assets/quote-experience/logo-200.avif";
import logo400Avif from "../../assets/quote-experience/logo-400.avif";
import logo200Webp from "../../assets/quote-experience/logo-200.webp";
import logo400Webp from "../../assets/quote-experience/logo-400.webp";

/* ------------------------------------------------------------------ icons */

const Check = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" /></svg>
);
const Clock = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M12 8v4.5l3 2" /></svg>
);
const Info = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.8} strokeLinecap="round" aria-hidden="true"><path d="M12 11v6M12 7.5v.01" /></svg>
);
const Arrow = ({ className = "" }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12h15M13 6l6 6-6 6" /></svg>
);
const Envelope = () => (
  <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinejoin="round" aria-hidden="true"><rect x="3" y="7" width="26" height="18" rx="2.5" /><path d="M4 9l12 9 12-9" /></svg>
);
const Lock = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2" /><path d="M8 10.5V8a4 4 0 018 0v2.5" /></svg>
);
const CloseX = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
);

/** Decorative metallic wave in a card's top-right corner. */
function Wave({ tone }: { tone: "silver" | "gold" }) {
  const c = tone === "gold" ? ["#f6d98c", "#f9e6b2", "#fdf2d3"] : ["#dbe2ea", "#e8edf2", "#f2f5f8"];
  return (
    <svg className="rqx-card__wave" viewBox="0 0 400 140" preserveAspectRatio="xMaxYMin meet" aria-hidden="true" focusable="false">
      <path d="M40 0 C120 70 250 92 400 74" fill="none" stroke={c[2]} strokeWidth="26" strokeLinecap="round" />
      <path d="M78 0 C150 52 265 70 400 50" fill="none" stroke={c[0]} strokeWidth="9" strokeLinecap="round" />
      <path d="M118 0 C178 36 280 50 400 30" fill="none" stroke={c[1]} strokeWidth="14" strokeLinecap="round" />
    </svg>
  );
}

/* ------------------------------------------------------------- artwork */

function HeroArt() {
  const [failed, setFailed] = useState(false);
  if (failed) return null; // the hero's navy gradient remains as a branded fallback
  return (
    <picture className="rqx-hero__art">
      <source type="image/avif" srcSet={`${hero768Avif} 768w, ${hero1280Avif} 1280w, ${hero2172Avif} 2172w`} sizes="100vw" />
      <source type="image/webp" srcSet={`${hero768Webp} 768w, ${hero1280Webp} 1280w, ${hero2172Webp} 2172w`} sizes="100vw" />
      <img src={hero1280Webp} width={2172} height={724} alt="" decoding="async" onError={() => setFailed(true)} />
    </picture>
  );
}

function Logo() {
  const [failed, setFailed] = useState(false);
  return (
    <div className="rqx-logo">
      {failed ? (
        <span className="rqx-wordmark" role="img" aria-label="Road America Auto Transport"><b>ROAD AMERICA</b><span>AUTO TRANSPORT</span></span>
      ) : (
        <picture>
          <source type="image/avif" srcSet={`${logo200Avif} 1x, ${logo400Avif} 2x`} />
          <source type="image/webp" srcSet={`${logo200Webp} 1x, ${logo400Webp} 2x`} />
          <img src={logo200Webp} width={200} height={160} alt="Road America Auto Transport" decoding="async" onError={() => setFailed(true)} />
        </picture>
      )}
    </div>
  );
}

function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" className="rqx-close" onClick={onClose} aria-label="Close">
      <CloseX />
    </button>
  );
}

/** "City, ST" kept on one line where possible (a long city may still wrap on its own). */
const keepTogether = (place: string) => place.replace(/,\s+/g, ",\u00a0");

function RouteText({ pickup, delivery }: { pickup?: string | null; delivery?: string | null }) {
  if (!pickup || !delivery) return <span className="rqx-skeleton" aria-hidden="true" />;
  return (
    <>
      {keepTogether(pickup)}
      <Arrow className="rqx-arrow" />
      <span className="rqx-sr">to</span>
      {keepTogether(delivery)}
    </>
  );
}

function Meta({ status, withRef }: { status: QuoteStatus | null; withRef?: string }) {
  const parts = [status?.vehicle, transportLabel(status?.transportType), withRef].filter(Boolean) as string[];
  if (parts.length === 0) return null;
  return (
    <>
      {parts.map((p, i) => (
        <span key={p} className="rqx-meta__part">
          {i > 0 && <span className="rqx-dot-sep" aria-hidden="true">·</span>}
          {p}
        </span>
      ))}
    </>
  );
}

function transportLabel(t?: string | null): string | null {
  if (!t) return null;
  const s = t.trim().toLowerCase();
  if (s.startsWith("open")) return "Open carrier";
  if (s.startsWith("encl")) return "Enclosed carrier";
  return t;
}

/* ------------------------------------------------------------- screens */

function WaitingHero({ status, onClose }: { status: QuoteStatus | null; onClose: () => void }) {
  return (
    <header className="rqx-hero rqx-hero--wait">
      <HeroArt />
      <Logo />
      {status?.pickup && status?.delivery && (
        <div className="rqx-route" aria-hidden="true">
          <span className="rqx-route__place"><span className="rqx-route__dot" /><span>{status.pickup}</span></span>
          <span className="rqx-route__line"><span className="rqx-route__pulse" /></span>
          <span className="rqx-route__place"><span className="rqx-route__dot" /><span>{status.delivery}</span></span>
        </div>
      )}
      <CloseButton onClose={onClose} />
    </header>
  );
}

function useElapsed(submittedAt: number, running: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    // Coming back to the tab: show the true elapsed time at once.
    const onVis = () => { if (!document.hidden) setNow(Date.now()); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [running]);
  return Math.max(0, now - submittedAt);
}

function WaitingScreen({ quote, status, headingId, onClose, announce }: { quote: QuoteCreated; status: QuoteStatus | null; headingId: string; onClose: () => void; announce: (m: string) => void }) {
  const elapsed = useElapsed(quote.submittedAt, true);
  const stage = waitingStage(elapsed);
  const extended = elapsed >= EXTENDED_WAIT_S * 1000;
  const message = WAITING_STAGES[stage].message;
  const firstStage = useRef(stage);
  useEffect(() => {
    // Announce reassurance changes (not the ticking timer, not the first message).
    if (stage !== firstStage.current) announce(message);
  }, [stage, message, announce]);

  return (
    <div className="rqx-screen" data-screen-part="waiting">
      <WaitingHero status={status} onClose={onClose} />
      <main className="rqx-main">
        <p className="rqx-chip"><span className="rqx-chip__icon"><Check /></span>Request received</p>
        <h2 id={headingId} tabIndex={-1} className="rqx-title">We’re preparing your quote</h2>
        <p className="rqx-subroute"><RouteText pickup={status?.pickup} delivery={status?.delivery} /></p>
        <p className="rqx-meta"><Meta status={status} /></p>
        <p className="rqx-ref">Reference {quote.referenceId}</p>
        <div className="rqx-status">
          <span className="rqx-status__est"><span className="rqx-spinner" aria-hidden="true" />{extended ? EXTENDED_ESTIMATE : USUAL_ESTIMATE}</span>
          <span className="rqx-status__time" aria-hidden="true">{formatElapsed(elapsed)} elapsed</span>
        </div>
        <p className="rqx-reassure"><span key={stage}>{message}</span></p>
        <div className="rqx-info"><Envelope /><span>We’ll email your quote even if you close this window.</span></div>
        <button type="button" className="rqx-btn-outline" onClick={onClose}>{WAITING_CLOSE_LABEL}</button>
      </main>
    </div>
  );
}

function PackageCard({ option, headingId, savingsCents, singleTotal, onBookClick }: { option: QuoteOption; headingId: string; savingsCents: number | null; singleTotal: boolean; onBookClick?: (pkg: "silver" | "gold") => void }) {
  const copy = PACKAGE_COPY[option.package];
  const gold = option.package === "gold";
  const id = cardId(headingId, option.package);
  const totalId = `${id}-total`;
  const note = gold ? "Price locked when booking is confirmed" : savingsCents != null ? `Save ${formatCents(savingsCents)} with Silver` : null;
  return (
    <section id={id} data-package={option.package} aria-labelledby={`${id}-name`} className={`rqx-card rqx-card--${option.package}`}>
      <Wave tone={option.package} />
      <div className="rqx-card__name">
        <h3 id={`${id}-name`} tabIndex={-1}>{copy.name}</h3>
        <p className="rqx-card__tagline">{copy.tagline}</p>
      </div>
      <p id={totalId} className="rqx-card__price">{formatUsd(option.total)}</p>
      <p className="rqx-card__label">Total transportation cost</p>
      <p className="rqx-card__note">{note ?? <span aria-hidden="true">&nbsp;</span>}</p>
      {/* U.S. Virgin Islands (Gold only): one total price, no payment breakdown. */}
      {singleTotal ? (
        <div className="rqx-card__rows rqx-card__rows--none" aria-hidden="true" />
      ) : (
        <dl className="rqx-card__rows">
          <div className="rqx-card__row"><dt>Authorized at booking</dt><dd>{formatUsd(option.payableToRoadAmerica)}</dd></div>
          <div className="rqx-card__row">
            <dt>{gold ? "Due at delivery" : "Pay carrier at delivery"}</dt>
            <dd>{formatUsd(option.payableToCarrierAtDelivery ?? (gold ? 0 : null))}</dd>
          </div>
        </dl>
      )}
      <div className="rqx-card__btnwrap">
        <a href={option.bookingUrl} aria-describedby={totalId} onClick={() => onBookClick?.(option.package)} className={`rqx-book rqx-book--${option.package}`}>
          {copy.button}
          <Arrow />
        </a>
      </div>
    </section>
  );
}

function ApprovedScreen({ quote, status, headingId, onClose, onBookClick }: { quote: QuoteCreated; status: QuoteStatus; headingId: string; onClose: () => void; onBookClick?: (pkg: "silver" | "gold") => void }) {
  const options = status.options ?? [];
  const order = (p: string) => (p === "silver" ? 0 : 1);
  const sorted = [...options].sort((a, b) => order(a.package) - order(b.package));
  const savings = silverSavingsCents(options);
  const single = sorted.length < 2;
  return (
    <div className="rqx-screen" data-screen-part="approved">
      <header className="rqx-hero rqx-hero--ready">
        <HeroArt />
        <Logo />
        <CloseButton onClose={onClose} />
        <div className="rqx-hero__text">
          <h2 id={headingId} tabIndex={-1} className="rqx-hero__title">{single ? "Your shipping quote is ready." : "Your quote is ready!"}</h2>
          <p className="rqx-hero__route"><RouteText pickup={status.pickup} delivery={status.delivery} /></p>
          <p className="rqx-hero__meta"><Meta status={status} withRef={status.reference || quote.referenceId} /></p>
        </div>
      </header>
      <main className="rqx-pricing">
        {status.usvi ? <UsviNote status={status} /> : status.goldOnly && <p className="rqx-usvi">{GOLD_ONLY_NOTE}</p>}
        <div id={optionsId(headingId)} className={`rqx-cards ${single ? "rqx-cards--single" : ""}`}>
          {sorted.map((o) => (
            <PackageCard key={o.package} option={o} headingId={headingId} savingsCents={o.package === "silver" ? savings : null} singleTotal={Boolean(status.usvi || status.goldOnly)} onBookClick={onBookClick} />
          ))}
        </div>
        <p className="rqx-disclosure">
          <Lock />
          <span><strong>Your card is authorized at booking.</strong> We charge only after a carrier accepts your shipment and we confirm the assignment.</span>
        </p>
        <button type="button" className="rqx-later" onClick={onClose}>Decide later</button>
      </main>
    </div>
  );
}

function UsviNote({ status }: { status: QuoteStatus }) {
  if (!status.usvi) return null;
  const { steps, pickupNote } = usviRouteCopy(status.usvi, status.pickup);
  return (
    <section className="rqx-usvi" aria-label="How your vehicle gets there">
      <h3>How your vehicle gets there</h3>
      <ol>{steps.map((s) => <li key={s}>{s}</li>)}</ol>
      <p style={{ marginTop: 8 }}>{pickupNote}</p>
      <p style={{ marginTop: 8 }}>{GOLD_ONLY_NOTE}</p>
    </section>
  );
}

const CHIP: Partial<Record<ScreenState, { label: string; tone: "" | "amber" | "neutral"; icon: ReactNode }>> = {
  review: { label: "Under review", tone: "amber", icon: <Clock /> },
  timeout: { label: "Request received", tone: "", icon: <Check /> },
  error: { label: "Request received", tone: "", icon: <Check /> },
  unavailable: { label: "Request received", tone: "", icon: <Check /> },
  expired: { label: "Quote unavailable", tone: "neutral", icon: <Info /> },
  invalid: { label: "Quote unavailable", tone: "neutral", icon: <Info /> },
};

function StateScreen({ quote, screen, status, headingId, checking, onRetry, onClose, onContinueClick }: { quote: QuoteCreated; screen: ScreenState; status: QuoteStatus | null; headingId: string; checking: boolean; onRetry: () => void; onClose: () => void; onContinueClick?: () => void }) {
  const copy = screenCopy(screen, {
    reason: status?.reason,
    bookedPackage: status?.bookedPackage,
    bookingConfirmed: status?.bookingConfirmed ?? status?.paymentAuthorized,
    continueUrl: status?.continueUrl,
    viewUrl: status?.viewUrl,
  });
  const booked = screen === "booked";
  const chip = booked
    ? { label: status?.bookingConfirmed || status?.paymentAuthorized ? "Booking confirmed" : "Booking in progress", tone: "" as const, icon: <Check /> }
    : screen === "expired" && status?.reason === "canceled"
      ? { label: "Booking canceled", tone: "neutral" as const, icon: <Info /> }
      : CHIP[screen] ?? CHIP.unavailable!;
  const primary = copy.actions?.filter((a) => a.kind === "primary") ?? [];
  const secondary = copy.actions?.filter((a) => a.kind === "secondary") ?? [];
  return (
    <div className="rqx-screen" data-screen-part={screen}>
      <WaitingHero status={status} onClose={onClose} />
      <main className="rqx-main">
        <p className={`rqx-chip ${chip.tone ? `rqx-chip--${chip.tone}` : ""}`}><span className="rqx-chip__icon">{chip.icon}</span>{chip.label}</p>
        <h2 id={headingId} tabIndex={-1} className="rqx-title">{copy.heading.replace(/\.$/, "")}</h2>
        {status?.pickup && status?.delivery && <p className="rqx-subroute"><RouteText pickup={status.pickup} delivery={status.delivery} /></p>}
        {status && <p className="rqx-meta"><Meta status={status} /></p>}
        <p className="rqx-ref">Reference {quote.referenceId}</p>
        {copy.body.map((line) => <p key={line} className="rqx-body">{line}</p>)}
        {primary.map((a: Action) => (
          <a key={a.label} href={a.href} className="rqx-btn-solid" onClick={() => (booked ? onContinueClick?.() : undefined)}>{a.label}<Arrow className="rqx-arrow" /></a>
        ))}
        {(screen === "timeout" || screen === "error") && (
          <button type="button" className="rqx-btn-outline" onClick={onRetry} disabled={checking}>
            {checking ? "Checking…" : screen === "timeout" ? "Check again" : "Try again"}
          </button>
        )}
        {screen !== "booked" && screen !== "expired" && screen !== "invalid" && (
          <div className="rqx-info"><Envelope /><span>We’ll email your quote even if you close this window.</span></div>
        )}
        <button type="button" className="rqx-btn-outline" onClick={onClose}>Close</button>
        {secondary.map((a: Action) => <a key={a.label} href={a.href} className="rqx-link">{a.label}</a>)}
        {secondary.length === 0 && screen !== "booked" && !copy.body.some((l) => l.includes(CONTACT_PHONE)) && <a href={CONTACT_PHONE_HREF} className="rqx-link">Questions? Call {CONTACT_PHONE}</a>}
      </main>
    </div>
  );
}

/* ------------------------------------------------------------ the dialog */

type Props = { quote: QuoteCreated; onClose: () => void };

/**
 * The full-screen quote experience shown after a quote is saved: waiting,
 * approved prices with Book Silver / Book Gold, and every other state.
 * Rendered in a portal above the whole site. Closing it only stops this
 * screen's read-only status checks; pricing, the quote email and booking
 * carry on without it.
 */
export default function QuoteExperience({ quote, onClose }: Props) {
  const headingId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const announcer = useRef<HTMLParagraphElement>(null);
  const { screen, status, checking, retry } = useQuoteStatus(quote.statusToken, quote.submittedAt);
  const journey = useJourneyTracking(quote, screen, headingId);

  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = () => {
      journey.closed();
      onClose();
    };
  }, [journey, onClose]);
  const close = () => closeRef.current();

  const announce = useCallback((m: string) => {
    if (announcer.current) announcer.current.textContent = m;
  }, []);

  // Announce each state change once (the waiting screen announces its own reassurance changes).
  const stateAnnouncement =
    screen === "in_progress" ? "Request received. We're preparing your quote." : screenCopy(screen, { optionCount: status?.options?.length, reason: status?.reason, bookedPackage: status?.bookedPackage, bookingConfirmed: status?.bookingConfirmed ?? status?.paymentAuthorized }).announce;
  useEffect(() => {
    announce(stateAnnouncement);
  }, [stateAnnouncement, announce]);

  // A new screen starts at the top, with focus on its heading.
  const showing = screen === "approved" && status?.options?.length ? "approved" : screen;
  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (el && typeof el.scrollTo === "function") el.scrollTo({ top: 0 });
    document.getElementById(headingId)?.focus({ preventScroll: true });
  }, [headingId, showing]);

  // Lock the page behind, hide it from assistive technology, keep Tab inside, close on Escape, restore afterwards.
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    // Lock the page behind. Both html and body: on phones, a page that is
    // wider than the screen would otherwise widen the layout viewport (and this
    // fixed overlay with it).
    const root = document.documentElement;
    const body = document.body;
    const scrollY = window.scrollY;
    const prevOverflow = [root.style.overflow, body.style.overflow];
    root.style.overflow = "hidden";
    body.style.overflow = "hidden";
    const self = dialogRef.current;
    const siblings = Array.from(document.body.children).filter((el) => el !== self && el.tagName !== "SCRIPT" && el.tagName !== "STYLE") as HTMLElement[];
    const prior = siblings.map((el) => [el, el.inert, el.getAttribute("aria-hidden")] as const);
    for (const el of siblings) { el.inert = true; el.setAttribute("aria-hidden", "true"); }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      root.style.overflow = prevOverflow[0];
      body.style.overflow = prevOverflow[1];
      if (window.scrollY !== scrollY) window.scrollTo(0, scrollY);
      for (const [el, wasInert, hidden] of prior) {
        el.inert = wasInert;
        if (hidden == null) el.removeAttribute("aria-hidden");
        else el.setAttribute("aria-hidden", hidden);
      }
      previouslyFocused?.focus?.({ preventScroll: true });
    };
  }, []);

  let content: ReactNode;
  if (screen === "approved" && status && (status.options?.length ?? 0) > 0) {
    content = <ApprovedScreen quote={quote} status={status} headingId={headingId} onClose={close} onBookClick={journey.bookClicked} />;
  } else if (screen === "in_progress") {
    content = <WaitingScreen quote={quote} status={status} headingId={headingId} onClose={close} announce={announce} />;
  } else {
    content = <StateScreen quote={quote} screen={screen === "approved" ? "review" : screen} status={status} headingId={headingId} checking={checking} onRetry={retry} onClose={close} onContinueClick={journey.continueClicked} />;
  }

  return createPortal(
    <div ref={dialogRef} className="rqx" role="dialog" aria-modal="true" aria-labelledby={headingId} data-screen={showing}>
      <p ref={announcer} aria-live="polite" aria-atomic="true" className="rqx-sr" />
      {content}
    </div>,
    document.body,
  );
}
