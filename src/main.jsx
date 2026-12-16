import React from 'react';
import { createRoot } from 'react-dom/client';
import IslamicPortalApp from './App.jsx';
import { initializePersistence } from './persistence.js';
import './index.css';

const root = createRoot(document.getElementById('root'));
const renderApp = () => root.render(
  <React.StrictMode>
    <IslamicPortalApp />
  </React.StrictMode>
);

initializePersistence().then(renderApp).catch((error) => {
  console.error('App initialization failed:', error);
  renderApp();
});

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/service-worker.js')
    .catch((error) => console.error('Service worker registration failed:', error));
}
