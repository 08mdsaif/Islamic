import React from 'react';
import { createRoot } from 'react-dom/client';
import IslamicPortalApp from './App.jsx';
import { initializePersistence } from './persistence.js';
import './index.css';

const root = createRoot(document.getElementById('root'));
root.render(
  <main role="status" className="min-h-screen grid place-content-center gap-4 bg-emerald-950 p-6 text-center text-white">
    <div aria-hidden="true" className="mx-auto h-12 w-12 animate-spin rounded-full border-4 border-amber-300/25 border-t-amber-300" />
    <h1 className="text-xl font-bold">Connecting to MongoDB…</h1>
    <p className="text-sm text-emerald-100">लोड हो रहा है · Loading your saved data</p>
  </main>
);
const renderApp = () => root.render(
  <React.StrictMode>
    <IslamicPortalApp />
  </React.StrictMode>
);

initializePersistence().then(renderApp).catch((error) => {
  console.error('App initialization failed:', error);
  root.render(
    <main role="alert" className="min-h-screen grid place-content-center gap-4 bg-emerald-950 p-6 text-center text-white">
      <h1 className="text-2xl font-bold">MongoDB connection required</h1>
      <p>{error.message}</p>
      <button
        type="button"
        className="justify-self-center rounded-lg bg-amber-400 px-5 py-2 font-bold text-emerald-950"
        onClick={() => window.location.reload()}
      >
        Retry
      </button>
    </main>
  );
});

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/service-worker.js')
    .catch((error) => console.error('Service worker registration failed:', error));
}
