import { createRoot } from 'react-dom/client';
import AdminBlogPage from '../../src/pages/AdminBlogPage';

export function mount() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  root.render(<AdminBlogPage />);
  return { el, unmount: () => { root.unmount(); el.remove(); } };
}
