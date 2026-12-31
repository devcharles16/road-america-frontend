import { useEffect, useRef } from "react";
import type { QuoteOption, QuoteStatus } from "../../services/quoteStatusService";
import type { ScreenState } from "../../lib/quoteStatusPolling";
import { formatUsd } from "../../lib/quoteStatusPolling";
import { cardId, optionsId, summaryId } from "../../lib/quoteConfirmationIds";
import { GOLD_ONLY_NOTE, PACKAGE_COPY, PAYMENT_TIMING_NOTE, SINGLE_TOTAL_TIMING_NOTE, screenCopy, usviRouteCopy, type Action } from "../../lib/quoteConfirmationCopy";

type Props = {
  referenceId: string;
  screen: ScreenState;
  status: QuoteStatus | null;
  checking: boolean;
  headingId: string;
  onRetry: () => void;
  onBookClick?: (pkg: "silver" | "gold") => void;
  onContinueClick?: () => void;
};


function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-10 w-10 rounded-full border-4 border-brand-red/20 border-t-brand-red motion-safe:animate-spin"
    />
  );
}

function Reference({ referenceId }: { referenceId: string }) {
  return (
    <div className="mt-6 rounded-2xl border border-[#172B3D]/10 bg-background-warm p-4 text-center">
      <p className="text-xs uppercase tracking-wider text-text-supporting">Quote reference</p>
      <p className="mt-1 font-mono text-2xl font-bold tracking-wider text-brand-redSoft">{referenceId}</p>
    </div>
  );
}

function Summary({ status, referenceId }: { status: QuoteStatus; referenceId: string }) {
  const rows: [string, string | null | undefined][] = [
    ["Vehicle", status.vehicle],
    ["Pickup", status.pickup],
    [status.usvi ? "Destination" : "Delivery", status.delivery],
    ["Transport type", status.transportType],
    ["Quote reference", status.reference || referenceId],
  ];
  return (
    <dl className="mt-5 grid grid-cols-1 gap-x-6 gap-y-2 rounded-2xl border border-[#172B3D]/10 bg-background-warm p-4 text-left text-sm sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-3 sm:block">
          <dt className="text-text-supporting">{label}</dt>
          <dd className="font-semibold text-text-primary">{value || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

/** U.S. Virgin Islands deliveries: inland transport, ocean freight and where to pick up. */
function UsviRoute({ status }: { status: QuoteStatus }) {
  if (!status.usvi) return null;
  const { steps, pickupNote } = usviRouteCopy(status.usvi, status.pickup);
  return (
    <section aria-label="How your vehicle gets there" className="mt-4 rounded-2xl border border-gold-border/60 bg-gold-bg p-4 text-left text-sm">
      <h3 className="font-semibold text-gold-heading">How your vehicle gets there</h3>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-text-primary">
        {steps.map((s) => <li key={s}>{s}</li>)}
      </ol>
      <p className="mt-2 text-text-muted">{pickupNote}</p>
      <p className="mt-2 text-text-muted">{GOLD_ONLY_NOTE}</p>
    </section>
  );
}

/** Both totals side by side above the detailed cards (small screens only), each linking to its card. */
function CompactComparison({ options, headingId }: { options: QuoteOption[]; headingId: string }) {
  const go = (pkg: string) => {
    const card = document.getElementById(cardId(headingId, pkg));
    if (!card) return;
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    card.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    card.querySelector<HTMLElement>("h3")?.focus({ preventScroll: true });
  };
  return (
    <div id={summaryId(headingId)} className="mt-5 grid grid-cols-2 gap-3 md:hidden" aria-label="Price comparison">
      {options.map((o) => {
        const copy = PACKAGE_COPY[o.package];
        const isGold = o.package === "gold";
        return (
          <button
            key={o.package}
            type="button"
            onClick={() => go(o.package)}
            className={`rounded-xl border-2 p-3 text-left focus:outline-none focus-visible:ring-4 ${isGold ? "border-gold-border bg-gold-bg focus-visible:ring-gold-border" : "border-slate-300 bg-slate-50 focus-visible:ring-slate-400"}`}
          >
            <span className={`block text-xs font-bold uppercase tracking-wide ${isGold ? "text-gold-heading" : "text-slate-700"}`}>{copy.name}</span>
            <span className="block text-xs text-text-muted">{copy.tagline}</span>
            <span className="mt-1 block text-lg font-bold text-text-primary">{formatUsd(o.total)}</span>
            <span className="mt-1 block text-xs font-semibold text-brand-red underline underline-offset-2">See details</span>
          </button>
        );
      })}
    </div>
  );
}

function OptionCard({ option, headingId, aligned, singleTotal, onBookClick }: { option: QuoteOption; headingId: string; aligned: boolean; singleTotal: boolean; onBookClick?: (pkg: "silver" | "gold") => void }) {
  const copy = PACKAGE_COPY[option.package];
  const isGold = option.package === "gold";
  const totalId = `${cardId(headingId, option.package)}-total`;
  return (
    <section
      id={cardId(headingId, option.package)}
      data-package={option.package}
      aria-labelledby={`${cardId(headingId, option.package)}-name`}
      // On wide screens the two cards share row tracks (subgrid), so totals,
      // breakdowns and buttons line up across the cards.
      className={`flex scroll-mt-4 flex-col rounded-2xl border-2 p-5 text-left ${aligned ? "md:row-span-5 md:grid md:grid-rows-subgrid md:gap-y-0" : ""} ${isGold ? "border-gold-border bg-gold-bg" : "border-slate-300 bg-slate-50"}`}
    >
      <h3 id={`${cardId(headingId, option.package)}-name`} tabIndex={-1} className="text-lg font-bold text-text-primary focus:outline-none">
        <span className={isGold ? "text-gold-heading" : "text-slate-700"}>{copy.name.toUpperCase()}</span>
        <span className="ml-2 font-semibold text-text-primary">{copy.tagline}</span>
      </h3>
      <p className="mt-1 text-sm text-text-muted">{copy.description}</p>

      <div className="mt-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-text-supporting">Total transportation cost</p>
        <p id={totalId} className="text-3xl font-bold text-text-primary">{formatUsd(option.total)}</p>
      </div>

      {/* U.S. Virgin Islands: one total price only, no payment breakdown. */}
      {!singleTotal && <dl className="mt-4 space-y-2 border-t border-[#172B3D]/10 pt-3 text-sm">
        <div className="flex justify-between gap-3">
          <dt className="text-text-muted">{copy.payableToRoadAmericaLabel}</dt>
          <dd className="whitespace-nowrap font-semibold text-text-primary">{formatUsd(option.payableToRoadAmerica)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-text-muted">{copy.carrierLabel}</dt>
          <dd className="whitespace-nowrap font-semibold text-text-primary">
            {isGold ? "None" : formatUsd(option.payableToCarrierAtDelivery)}
          </dd>
        </div>
      </dl>}

      <div className="mt-5 w-full md:self-end">
        <a
          href={option.bookingUrl}
          aria-describedby={totalId}
          onClick={() => onBookClick?.(option.package)}
          className={`block w-full rounded-xl py-3 text-center font-semibold text-white shadow-lg transition focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2 active:scale-[0.98] ${
            isGold ? "bg-[#8B6527] hover:bg-[#74531f] focus-visible:ring-gold-border" : "bg-slate-600 hover:bg-slate-700 focus-visible:ring-slate-400"
          }`}
        >
          {copy.button}
        </a>
      </div>
    </section>
  );
}

function ActionLinks({ actions, onPrimaryClick }: { actions: Action[]; onPrimaryClick?: () => void }) {
  return (
    <div className="mt-5 space-y-2">
      {actions.map((a) =>
        a.kind === "primary" ? (
          <a
            key={a.label}
            href={a.href}
            onClick={() => onPrimaryClick?.()}
            className="block w-full rounded-xl bg-brand-red py-3 text-center font-semibold text-white shadow-lg transition hover:bg-brand-redSoft focus:outline-none focus-visible:ring-4 focus-visible:ring-brand-red/40"
          >
            {a.label}
          </a>
        ) : (
          <a key={a.label} href={a.href} className="block text-center text-sm font-semibold text-brand-red underline underline-offset-2">
            {a.label}
          </a>
        ),
      )}
    </div>
  );
}

/**
 * The confirmation screen's content for every state. Rendered inside the
 * quote success modal and on the /quote-ab success step.
 */
export default function QuoteConfirmationPanel({ referenceId, screen, status, checking, headingId, onRetry, onBookClick, onContinueClick }: Props) {
  const options = screen === "approved" ? status?.options ?? [] : [];
  const copy = screenCopy(screen, {
    reason: status?.reason,
    bookedPackage: status?.bookedPackage,
    bookingConfirmed: status?.bookingConfirmed ?? status?.paymentAuthorized,
    optionCount: options.length || undefined,
    continueUrl: status?.continueUrl,
    viewUrl: status?.viewUrl,
  });
  const announcer = useRef<HTMLParagraphElement>(null);

  // Announce each state change once to screen readers.
  useEffect(() => {
    if (announcer.current) announcer.current.textContent = copy.announce;
  }, [copy.announce]);

  const both = options.length > 1;

  return (
    <div>
      <p ref={announcer} aria-live="polite" aria-atomic="true" className="sr-only" />

      <h2 id={headingId} tabIndex={-1} className="text-2xl font-bold text-text-primary focus:outline-none">
        {copy.heading}
      </h2>
      {copy.body.map((line) => (
        <p key={line} className="mt-3 text-text-muted">{line}</p>
      ))}

      {screen === "in_progress" && (
        <div className="mt-6 flex flex-col items-center gap-3" aria-hidden="true">
          <Spinner />
        </div>
      )}

      {screen === "approved" && status && (
        <>
          {both && <CompactComparison options={options} headingId={headingId} />}
          <Summary status={status} referenceId={referenceId} />
          {status.usvi ? <UsviRoute status={status} /> : status.goldOnly && <p className="mt-4 rounded-xl bg-gold-bg p-3 text-sm text-gold-heading">{GOLD_ONLY_NOTE}</p>}
          <div id={optionsId(headingId)} className={`mt-5 grid gap-4 ${both ? "md:grid-cols-2 md:gap-x-4" : ""}`}>
            {options.map((o) => (
              <OptionCard key={o.package} option={o} headingId={headingId} aligned={both} singleTotal={Boolean(status.usvi || status.goldOnly)} onBookClick={onBookClick} />
            ))}
          </div>
          <p className="mt-4 text-left text-xs text-text-supporting">{status.usvi || status.goldOnly ? SINGLE_TOTAL_TIMING_NOTE : PAYMENT_TIMING_NOTE}</p>
        </>
      )}

      {copy.actions && copy.actions.length > 0 && <ActionLinks actions={copy.actions} onPrimaryClick={screen === "booked" ? onContinueClick : undefined} />}

      {(screen === "timeout" || screen === "error") && (
        <button
          type="button"
          onClick={onRetry}
          disabled={checking}
          className="mt-5 w-full rounded-xl border border-brand-red py-3 font-semibold text-brand-red transition hover:bg-brand-red/10 disabled:opacity-60"
        >
          {checking ? "Checking…" : screen === "timeout" ? "Check again" : "Try again"}
        </button>
      )}

      {screen !== "approved" && <Reference referenceId={referenceId} />}
    </div>
  );
}
