import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

if (typeof window !== 'undefined') {
  // Clean up any stale dev service worker left from previous preview sessions
  if (import.meta.env.DEV && 'serviceWorker' in navigator) {
    void navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => {});
  }

  // Auto-recover once if a stale cached HTML tries to load an outdated JS chunk after a deploy
  const RELOAD_GUARD_KEY = 'meu_app_mercado_chunk_reload_at';
  const safeReloadOnce = () => {
    try {
      const last = Number(window.sessionStorage.getItem(RELOAD_GUARD_KEY) || '0');
      if (Date.now() - last < 15000) return;
      window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
    } catch {
      // Ignore storage access errors
    }
    window.location.reload();
  };

  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    safeReloadOnce();
  });

  if (!import.meta.env.DEV && 'serviceWorker' in navigator) {
    let hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController) {
        safeReloadOnce();
      }
      hadController = true;
    });
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
