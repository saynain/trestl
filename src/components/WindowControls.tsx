import { useEffect, useState } from 'react';
import { onWindowSize, windowAction } from '../lib/desktop-window';

/** Drawn on a 10px grid, so the strokes stay sharp at every display scale. */
const icons = {
  minimize: 'M0.5 5.5h9',
  maximize: 'M1.5 1.5h7v7h-7z',
  restore: 'M2.5 2.5v-1h6v6h-1M1.5 2.5h6v6h-6z',
  close: 'M1 1l8 8M9 1l-8 8',
};
const Icon = ({ name }: { name: keyof typeof icons }) => (
  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
    <path d={icons[name]} fill="none" stroke="currentColor" />
  </svg>
);

/** Trestl Desktop on Windows and floating Linux desktops: the window's own buttons. */
export function WindowControls() {
  const [maximized, setMaximized] = useState(() =>
    document.documentElement.hasAttribute('data-maximized'),
  );
  useEffect(() => onWindowSize((size) => setMaximized(size.maximized)), []);
  return (
    <div className="window-controls" role="group" aria-label="Window">
      <button type="button" aria-label="Minimize" onClick={() => void windowAction('minimize')}>
        <Icon name="minimize" />
      </button>
      <button
        type="button"
        aria-label={maximized ? 'Restore' : 'Maximize'}
        onClick={() => void windowAction('maximize')}
      >
        <Icon name={maximized ? 'restore' : 'maximize'} />
      </button>
      <button
        type="button"
        className="window-close"
        aria-label="Close"
        onClick={() => void windowAction('close')}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
