// The same global sheets, in the same order, as src/main.tsx.
import '@fontsource-variable/inter';
import '@fontsource-variable/inter/wght-italic.css';
import '../../src/styles/tokens.css';
import '../../src/styles/base.css';
import '../../src/styles/primitives.css';
import '../../src/styles/shell.css';
import '../../src/lib/themes/themes.css';
import './demo.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from '../../src/App';
import { KeyboardProvider } from '../../src/lib/keyboard';
import { installTooltips } from '../../src/components/Tooltip';
import { watchOverlayExits } from '../../src/components/motion';
import { followWebsiteTheme } from './preferences';

// Demo transport and appearance inheritance are supplied at build time. The UI is production code.
(window as Window & { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH =
  '/demo/excalidraw-assets/';
followWebsiteTheme();
installTooltips();
watchOverlayExits();
if (!window.location.hash) window.location.hash = '/project/studio?tab=board';
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <KeyboardProvider>
      <App />
    </KeyboardProvider>
  </React.StrictMode>,
);
