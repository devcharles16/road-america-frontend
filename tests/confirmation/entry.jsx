import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import QuoteSuccessModal from '../../src/components/QuoteSuccessModal';

// The quote experience renders in a portal on <body>, so queries use the whole body.
export function mount(quote, onClose = () => {}, { strict = false } = {}) {
  const host = document.createElement('div');
  host.id = 'page-root';
  document.body.appendChild(host);
  const root = createRoot(host);
  const modal = <QuoteSuccessModal isOpen onClose={onClose} quote={quote} />;
  flushSync(() => root.render(strict ? <StrictMode>{modal}</StrictMode> : modal));
  return { el: document.body, host, unmount: () => { root.unmount(); host.remove(); } };
}
