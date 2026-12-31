import { useEffect, useId, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { type QuoteCreated } from "../services/shipmentsService";
import QuoteConfirmationPanel from "./quote-confirmation/QuoteConfirmationPanel";
import { useQuoteStatus } from "./quote-confirmation/useQuoteStatus";
import { useJourneyTracking } from "./quote-confirmation/useJourneyTracking";
import { WAITING_CLOSE_LABEL } from "../lib/quoteConfirmationCopy";

interface QuoteSuccessModalProps {
    isOpen: boolean;
    onClose: () => void;
    quote: QuoteCreated | null;
}

// The confirmation screen shown after a quote is saved. While the quote is
// priced it shows progress; once approved it shows the eligible Silver/Gold
// options with their booking links. Closing it at any time only stops this
// screen's read-only status checks: pricing, the quote email and booking all
// carry on without it.
export default function QuoteSuccessModal({ isOpen, onClose, quote }: QuoteSuccessModalProps) {
    if (!quote) return null;
    return (
        <AnimatePresence>
            {isOpen && <ModalBody key={quote.referenceId} quote={quote} onClose={onClose} />}
        </AnimatePresence>
    );
}

function ModalBody({ quote, onClose }: { quote: QuoteCreated; onClose: () => void }) {
    const headingId = useId();
    const dialogRef = useRef<HTMLDivElement>(null);
    const { screen, status, checking, retry } = useQuoteStatus(quote.statusToken, quote.submittedAt);
    const journey = useJourneyTracking(quote, screen, headingId);

    const closeRef = useRef(onClose);
    useEffect(() => {
        closeRef.current = () => {
            journey.closed();
            onClose();
        };
    }, [journey, onClose]);

    // Move focus to the heading on open and when the prices appear (other state
    // changes are announced by the panel's live region without moving focus).
    const pricesShowing = screen === "approved";
    useEffect(() => {
        document.getElementById(headingId)?.focus();
    }, [headingId, pricesShowing]);

    // Keep Tab inside the dialog, close on Escape, restore focus afterwards.
    useEffect(() => {
        const previouslyFocused = document.activeElement as HTMLElement | null;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                closeRef.current();
                return;
            }
            if (e.key !== "Tab" || !dialogRef.current) return;
            const focusable = Array.from(
                dialogRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')
            );
            if (focusable.length === 0) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (e.shiftKey && document.activeElement === first) {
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
            previouslyFocused?.focus?.();
        };
    }, []);

    const close = () => closeRef.current();
    const wide = screen === "approved" && (status?.options?.length ?? 0) > 1;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4 py-6">
            {/* Backdrop closes the screen, except once prices are showing, so a stray tap doesn't hide them. */}
            <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={screen === "approved" ? undefined : close}
                className="absolute inset-0 bg-black/40 backdrop-blur-sm"
            />

            <motion.div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={headingId}
                initial={{ opacity: 0, scale: 0.95, y: 20 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 20 }}
                className={`relative max-h-full w-full overflow-y-auto rounded-3xl border border-[#172B3D]/10 bg-white text-center shadow-2xl ${wide ? "max-w-3xl" : "max-w-lg"}`}
            >
                <button
                    type="button"
                    onClick={close}
                    aria-label="Close"
                    className="absolute right-4 top-4 rounded-full p-2 text-text-supporting transition hover:bg-[#172B3D]/5 hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-red"
                >
                    <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                </button>

                <div className="px-6 pb-8 pt-10 sm:px-8">
                    <QuoteConfirmationPanel
                        referenceId={quote.referenceId}
                        screen={screen}
                        status={status}
                        checking={checking}
                        headingId={headingId}
                        onRetry={retry}
                        onBookClick={journey.bookClicked}
                        onContinueClick={journey.continueClicked}
                    />

                    <button
                        type="button"
                        onClick={close}
                        className="mt-6 w-full rounded-xl bg-[#172B3D]/5 py-3 font-semibold text-text-primary transition hover:bg-[#172B3D]/10 active:scale-[0.98]"
                    >
                        {screen === "approved" ? "Close and decide later" : screen === "in_progress" ? WAITING_CLOSE_LABEL : "Close"}
                    </button>
                </div>
            </motion.div>
        </div>
    );
}
