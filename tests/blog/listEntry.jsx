import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import BlogListPage from '../../src/pages/BlogListPage';

export function mount() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  root.render(<HelmetProvider><MemoryRouter><BlogListPage /></MemoryRouter></HelmetProvider>);
  return { el, unmount: () => { root.unmount(); el.remove(); } };
}
