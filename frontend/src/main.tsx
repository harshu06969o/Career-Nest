/** Start React in the empty root element from index.html and load the shared styles. */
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
