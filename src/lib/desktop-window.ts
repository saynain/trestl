/*
 * Trestl Desktop: the page and the native window around it (src-tauri/src/chrome.rs).
 * The page runs to the window's top edge. Who draws the window buttons depends on the system:
 * macOS lays its own over the page, Windows and floating Linux desktops use the page's
 * (components/WindowControls.tsx), and tiling compositors have none.
 */
export type WindowFrame = 'overlay' | 'page' | 'compositor';
export type WindowAction = 'minimize' | 'maximize' | 'close' | 'updates' | 'data';
type DesktopWindow = Window & {
  __TRESTL_WINDOW__?: { frame?: WindowFrame; look?: { color: string; dark: boolean } | null };
  __TAURI__?: { core: { invoke: (command: string, args?: unknown) => Promise<unknown> } };
};

/** What the macOS menu bar can ask of the workspace (src-tauri/src/menu.rs). */
export const menuActions = [
  'create',
  'search',
  'sidebar',
  'help',
  'home',
  'inbox',
  'myWork',
  'projects',
  'settings',
] as const;
export type MenuAction = (typeof menuActions)[number];

/** The frame of this window, or null in a browser. */
export function windowFrame(): WindowFrame | null {
  if (import.meta.env?.VITE_TRESTL_DESKTOP !== 'true') return null;
  return (window as DesktopWindow).__TRESTL_WINDOW__?.frame ?? 'compositor';
}
/** The value for `data-tauri-drag-region` on headers that also move the window. */
export const dragRegion = () =>
  ['overlay', 'page'].includes(windowFrame() ?? '') ? 'deep' : undefined;

/** Whether the workspace was dark the last time: its theme is known only after it has loaded. */
export const rememberedDark = () => (window as DesktopWindow).__TRESTL_WINDOW__?.look?.dark;

export type WindowSize = { maximized: boolean; fullscreen: boolean };
export function onWindowSize(handler: (size: WindowSize) => void) {
  const changed = (event: Event) => handler((event as CustomEvent<WindowSize>).detail);
  window.addEventListener('trestl:window', changed);
  return () => window.removeEventListener('trestl:window', changed);
}

export async function windowAction(action: WindowAction) {
  await (window as DesktopWindow).__TAURI__?.core.invoke('window_action', { action });
}

/** Any CSS colour as #rrggbb. Custom themes may use oklch() or color-mix(). */
function hexColor(color: string): string | null {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context || !color) return null;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
  return '#' + [red, green, blue].map((part) => part.toString(16).padStart(2, '0')).join('');
}

/** What the stylesheet and the native window need to know about each other. */
export function watchWindow() {
  const root = document.documentElement;
  root.dataset.frame = windowFrame() ?? undefined;
  onWindowSize((size) => {
    root.toggleAttribute('data-maximized', size.maximized);
    root.toggleAttribute('data-fullscreen', size.fullscreen);
  });
  // The browser's own menu offers Back and Reload. It stays where it edits or copies text.
  document.addEventListener('contextmenu', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (
      !target?.closest(
        'input, textarea, [contenteditable]:not([contenteditable="false"]), a, img',
      ) &&
      !window.getSelection()?.toString()
    )
      event.preventDefault();
  });
}

let reported = '';
/**
 * Keep the native window behind the page in the frame colour of the signed-in person's theme, now
 * and at the next start (src/lib/themes calls this whenever it applies one).
 */
export function rememberWindowLook() {
  const bridge = (window as DesktopWindow).__TAURI__;
  if (!bridge) return;
  const root = document.documentElement;
  const probe = document.createElement('span');
  probe.style.cssText = 'display:none;background-color:var(--frame)';
  root.append(probe);
  const color = hexColor(getComputedStyle(probe).backgroundColor);
  probe.remove();
  const dark = root.dataset.theme === 'dark';
  if (!color || reported === `${color}${dark}`) return;
  reported = `${color}${dark}`;
  bridge.core.invoke('window_look', { color, dark }).catch(() => {});
}

/** Run `handler` for items chosen in the macOS menu bar. Returns the cleanup. */
export function onMenuAction(handler: (action: MenuAction) => void) {
  const chosen = (event: Event) => {
    const action = (event as CustomEvent<unknown>).detail;
    if (menuActions.some((known) => known === action)) handler(action as MenuAction);
  };
  window.addEventListener('trestl:menu', chosen);
  return () => window.removeEventListener('trestl:menu', chosen);
}
