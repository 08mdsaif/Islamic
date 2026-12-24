import React from 'react';
import { createRoot } from 'react-dom/client';
import IslamicPortalApp from './App.jsx';
import { initializePersistence } from './persistence.js';
import './index.css';

const root = createRoot(document.getElementById('root'));
root.render(
  <main role="status" className="min-h-screen grid place-content-center gap-5 bg-emerald-950 p-6 text-center text-white">
    <div aria-hidden="true" className="relative mx-auto grid h-20 w-20 place-items-center">
      <div className="absolute inset-0 animate-spin rounded-full border-2 border-amber-300/20 border-t-amber-300 motion-reduce:animate-none" />
      <div className="absolute inset-3 animate-pulse rounded-full bg-amber-300/10 shadow-[0_0_35px_rgba(251,191,36,0.2)] motion-reduce:animate-none" />
      <span className="relative text-3xl">📖</span>
    </div>
    <h1 className="text-xl font-bold">Welcome to Islamic Knowledge</h1>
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
