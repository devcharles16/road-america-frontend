import { useId } from "react";
import type { QuoteCreated } from "../../services/shipmentsService";
import QuoteConfirmationPanel from "./QuoteConfirmationPanel";
import { useQuoteStatus } from "./useQuoteStatus";
import { useJourneyTracking } from "./useJourneyTracking";

/** The confirmation screen as a page section (used by /quote-ab's success step). */
export default function InlineQuoteConfirmation({ quote }: { quote: QuoteCreated }) {
  const headingId = useId();
  const { screen, status, checking, retry } = useQuoteStatus(quote.statusToken, quote.submittedAt);
  const journey = useJourneyTracking(quote, screen, headingId);
  return (
    <section aria-labelledby={headingId} className="w-full max-w-3xl rounded-3xl border border-[#172B3D]/10 bg-white p-6 text-center shadow-xl sm:p-8">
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
    </section>
  );
}
