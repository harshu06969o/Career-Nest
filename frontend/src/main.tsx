/**
 * ============================================================================
 * REACT APPLICATION ENTRY POINT (main.tsx)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Bootstraps the React 19 application into the browser's Document Object Model (DOM).
 * - Finds the HTML mount point `<div id="root"></div>` located in `index.html`.
 * - Wraps the root `<App />` component inside React's `<StrictMode>` to highlight
 *   potential side effects and deprecated patterns during development.
 * - Imports the global Tailwind CSS stylesheet (`./index.css`).
 * ============================================================================
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

// Find the HTML element where React will render the entire application
const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Fatal Error: Root DOM element with id "root" was not found in index.html.');
}

// Mount the React application
createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>
);
