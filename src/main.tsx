// Global sheets load first so component sheets can build on them.
import '@fontsource-variable/inter';
import '@fontsource-variable/inter/wght-italic.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/primitives.css';
import './styles/shell.css';
import './lib/themes/themes.css';
import './desktop.css';
import { watchDesktopUpdates } from './lib/desktop-updates';
import { rememberedDark, watchWindow, windowFrame } from './lib/desktop-window';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { KeyboardProvider } from './lib/keyboard';
import { installTooltips } from './components/Tooltip';
import { watchOverlayExits } from './components/motion';
import { WindowControls } from './components/WindowControls';
(window as Window & { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH =
  '/excalidraw-assets/';
// Until someone signs in and their appearance preference applies (App.tsx), follow the system.
// The desktop app remembers the last theme, so its window does not change colour while it opens.
document.documentElement.dataset.theme =
  (rememberedDark() ?? window.matchMedia('(prefers-color-scheme: dark)').matches)
    ? 'dark'
    : 'light';
if (import.meta.env.VITE_TRESTL_DESKTOP === 'true') {
  watchDesktopUpdates();
  document.documentElement.dataset.desktop =
    import.meta.env.VITE_TRESTL_DESKTOP_PLATFORM === 'darwin'
      ? 'macos'
      : import.meta.env.VITE_TRESTL_DESKTOP_PLATFORM;
  watchWindow();
}
// One delegated tooltip for every title, and exit motion for popovers rendered elsewhere.
installTooltips();
watchOverlayExits();
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {import.meta.env.VITE_TRESTL_DESKTOP === 'true' && (
      <div className="desktop-drag-strip" data-tauri-drag-region aria-hidden="true" />
    )}
    {windowFrame() === 'page' && <WindowControls />}
    <KeyboardProvider>
      <App />
    </KeyboardProvider>
  </React.StrictMode>,
);
