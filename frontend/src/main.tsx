import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import { api } from './api';
import { restoreCachedTheme } from './utils/themeApplier';
import { initRUM } from './utils/rum';

if (window.electronAPI) {
  void api.templatesList().catch(() => {
    console.warn('No se pudo precargar el catálogo de plantillas.');
  });
}

restoreCachedTheme();
initRUM();

const root = ReactDOM.createRoot(document.getElementById('root')!);

const isDev = import.meta.env.DEV;

root.render(
  isDev ? (
    <React.StrictMode>
      <App />
    </React.StrictMode>
  ) : (
    <App />
  ),
);
