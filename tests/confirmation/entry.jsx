import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import QuoteSuccessModal from '../../src/components/QuoteSuccessModal';

export function mount(quote, onClose = () => {}, { strict = false } = {}) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  const modal = <QuoteSuccessModal isOpen onClose={onClose} quote={quote} />;
  flushSync(() => root.render(strict ? <StrictMode>{modal}</StrictMode> : modal));
  return { el, unmount: () => { root.unmount(); el.remove(); } };
}
