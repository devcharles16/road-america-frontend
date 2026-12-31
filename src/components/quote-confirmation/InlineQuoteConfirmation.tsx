import { useState } from "react";
import type { QuoteCreated } from "../../services/shipmentsService";
import QuoteExperience from "../quote-experience/QuoteExperience";

/**
 * /quote-ab's success step: opens the full-screen quote experience. After the
 * customer closes it, a short summary stays on the page with a way to reopen it.
 */
export default function InlineQuoteConfirmation({ quote }: { quote: QuoteCreated }) {
  const [open, setOpen] = useState(true);
  return (
    <section aria-label="Your quote request" className="w-full max-w-3xl rounded-3xl border border-[#172B3D]/10 bg-white p-6 text-center shadow-xl sm:p-8">
      <h2 className="text-2xl font-bold text-text-primary">Your request has been received.</h2>
      <p className="mt-3 text-text-muted">We'll email your quote as soon as it's ready.</p>
      <p className="mt-4 text-sm text-text-supporting">Reference <span className="font-mono font-semibold">{quote.referenceId}</span></p>
      {quote.statusToken && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-6 w-full rounded-xl bg-[#0a1a33] py-3 font-semibold text-white transition hover:bg-[#12294d] focus:outline-none focus-visible:ring-4 focus-visible:ring-[#2563eb]/40"
        >
          View my quote
        </button>
      )}
      {open && <QuoteExperience quote={quote} onClose={() => setOpen(false)} />}
    </section>
  );
}
