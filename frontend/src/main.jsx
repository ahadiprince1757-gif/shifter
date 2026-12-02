
import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { ErrorBoundary } from './components/ErrorBoundary'
import App from './App.jsx'
import './design-system/index.css'
import './index.css'

// Automatically reload when a deployment update makes older chunk hashes obsolete (online only)
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return;
  }
  window.location.reload();
});

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ErrorBoundary>
  </React.StrictMode>,
)
