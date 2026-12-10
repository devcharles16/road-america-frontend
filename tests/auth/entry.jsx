import React from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider, useAuth } from '__AUTH_CONTEXT__';

function Probe() {
  globalThis.__AUTH__ = useAuth();
  return null;
}

export function mount({ strict = false } = {}) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  const tree = (
    <AuthProvider>
      <Probe />
    </AuthProvider>
  );
  root.render(strict ? <React.StrictMode>{tree}</React.StrictMode> : tree);
  return { unmount: () => root.unmount() };
}
