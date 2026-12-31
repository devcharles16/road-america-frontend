import { type QuoteCreated } from "../services/shipmentsService";
import QuoteExperience from "./quote-experience/QuoteExperience";

interface QuoteSuccessModalProps {
    isOpen: boolean;
    onClose: () => void;
    quote: QuoteCreated | null;
}

// The confirmation shown after a quote is saved, used by every quote form: the
// full-screen quote experience (waiting, then approved Silver/Gold prices with
// their booking links, or the matching state screen). Closing it at any time
// only stops its read-only status checks: pricing, the quote email and booking
// all carry on without it.
export default function QuoteSuccessModal({ isOpen, onClose, quote }: QuoteSuccessModalProps) {
    if (!quote || !isOpen) return null;
    return <QuoteExperience key={quote.referenceId} quote={quote} onClose={onClose} />;
}
