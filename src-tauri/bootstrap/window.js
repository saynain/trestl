// The colour, and the buttons where the page draws them, for the windows that ship with Trestl.
// The workspace draws the same buttons in src/components/WindowControls.tsx.
const { frame, look } = window.__TRESTL_WINDOW__;
if (look) document.documentElement.style.setProperty('--frame', look.color);
document.addEventListener('contextmenu', (event) => event.preventDefault());
if (frame === 'page') {
  document.documentElement.toggleAttribute('data-outlined', navigator.userAgent.includes('Linux'));
  const main = !document.querySelector('[data-window="updates"]');
  const buttons = [
    ['minimize', 'Minimize', 'M0.5 5.5h9'],
    ['maximize', 'Maximize', 'M1.5 1.5h7v7h-7z'],
    ['close', 'Close', 'M1 1l8 8M9 1l-8 8'],
  ];
  const controls = document.createElement('div');
  controls.className = 'window-controls';
  for (const [action, label, path] of main ? buttons : buttons.slice(2)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `window-${action}`;
    button.setAttribute('aria-label', label);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [name, value] of Object.entries({ width: 10, height: 10, viewBox: '0 0 10 10' }))
      svg.setAttribute(name, value);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    for (const [name, value] of Object.entries({ d: path, fill: 'none', stroke: 'currentColor' }))
      line.setAttribute(name, value);
    svg.append(line);
    button.append(svg);
    button.addEventListener('click', () => {
      const { invoke } = window.__TAURI__.core;
      void (main ? invoke('window_action', { action }) : invoke('update_close'));
    });
    controls.append(button);
  }
  document.body.append(controls);
}
