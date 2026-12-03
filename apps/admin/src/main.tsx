import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import '@fontsource-variable/figtree/wght.css';
import '@fontsource-variable/space-grotesk/wght.css';
import '@fontsource/instrument-serif/latin-400-italic.css';
import './ui/theme.css';
import App from './app/App.tsx';
import { Router } from './app/Router.tsx';
import { dropStaleDraft } from './features/signup/progress.ts';
import { queryClient } from './lib/query.ts';
import { clearPersisted, persistCache, restoreCache } from './lib/persist.ts';
import { applyTheme } from './lib/theme.ts';
import { BASE } from './app/paths.ts';
import { platform } from './platform/index.ts';

const demoToken = new URLSearchParams(location.hash.slice(1)).get('demo');
if (demoToken) {
  history.replaceState(history.state, '', location.pathname + location.search);
  await clearPersisted();
  const result = await fetch('/admin/v1/auth/demo', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: demoToken }),
  }).catch(() => null);
  if (!result?.ok) {
    document.getElementById('root')!.textContent =
      'Acesso de demonstração indisponível. Gere um novo link pelo CRM.';
    throw new Error('Demo access link could not be used');
  }
}

applyTheme();
dropStaleDraft();

// the website's service worker (prod only: in dev a cache would fight vite HMR), or the app's
// session token and bundle update check
await platform.ready();
void navigator.storage?.persist?.().catch(() => undefined);

// iOS only paints :active (the `press` feedback) once the page listens for touches
document.addEventListener('touchstart', () => undefined, { passive: true });

await restoreCache(queryClient);
persistCache(queryClient);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* no startTransition: a screen whose chunk is slow (fresh deploy, cold cache) must show its
          skeleton at once, not leave the old one frozen */}
      <Router basename={BASE}>
        <App />
      </Router>
    </QueryClientProvider>
  </StrictMode>,
);
