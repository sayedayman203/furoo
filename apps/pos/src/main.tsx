import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { I18nProvider } from './i18n';
import { TillProvider } from './till';
import './styles.css';

// The service worker (generated at build time) makes the till start with no network.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`));
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <TillProvider>
        <App />
      </TillProvider>
    </I18nProvider>
  </StrictMode>,
);
