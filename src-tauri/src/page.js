// Runs at the start of every page in a Trestl window, after chrome.rs has defined
// __TRESTL_WINDOW__ as { frame, look }.
(() => {
  const { frame, look } = window.__TRESTL_WINDOW__;

  // The stylesheet arrives before the page's own script, so a dark workspace would be light for a
  // moment. Some webviews run this before the document has its root element.
  const dress = () => {
    const root = document.documentElement;
    if (root) root.dataset.theme = look.dark ? 'dark' : 'light';
    return !!root;
  };
  if (look && !dress())
    new MutationObserver((_, observer) => {
      if (dress()) observer.disconnect();
    }).observe(document, { childList: true });

  // Without a system title bar the page moves its window. Tauri would hand the window to the
  // system at the first press, and the second press of a double click then never arrives. So the
  // window moves once the pointer does, and two clicks in place fill the screen.
  if (frame !== 'page') return;
  const invoke = (command) =>
    window.__TAURI_INTERNALS__.invoke(`plugin:window|${command}`).catch(() => {});
  const controls =
    'a, button, input, select, textarea, label, summary, [role="button"], [role="link"], ' +
    '[role="menuitem"], [role="tab"], [tabindex], [contenteditable]';
  const movesWindow = (target) => {
    if (!(target instanceof Element)) return false;
    const region = target.closest('[data-tauri-drag-region]');
    if (region?.getAttribute('data-tauri-drag-region') !== 'deep')
      return !!region && target === region;
    const control = target.closest(controls);
    return !control || !region.contains(control);
  };
  let held = null;
  const on = (type, handler) => window.addEventListener(type, handler, true);
  on('mousedown', (event) => {
    held = null;
    if (event.button !== 0 || !movesWindow(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    held = { x: event.screenX, y: event.screenY };
  });
  on('mousemove', (event) => {
    if (!held) return;
    if (!(event.buttons & 1)) held = null;
    else if (Math.hypot(event.screenX - held.x, event.screenY - held.y) >= 4) {
      held = null;
      invoke('start_dragging');
    }
  });
  on('mouseup', () => {
    held = null;
  });
  on('dblclick', (event) => {
    if (event.button === 0 && movesWindow(event.target)) invoke('internal_toggle_maximize');
  });
})();
