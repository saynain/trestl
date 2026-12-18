import { decodeScenery } from './scenery';

const key = 'trestl.website.theme';
const root = document.documentElement;
const system = matchMedia('(prefers-color-scheme: dark)');
const motion = matchMedia('(prefers-reduced-motion: no-preference)');
const toggle = document.querySelector<HTMLButtonElement>('#site-theme');
const night = document.querySelector('.scenery.night');
let choice = 'system';
try {
  choice = localStorage.getItem(key) || 'system';
} catch {
  /* Session-only preference. */
}

function prepareTransition() {
  root.classList.add('scenery-ready');
}
toggle?.addEventListener('pointerenter', prepareTransition);
toggle?.addEventListener('focus', prepareTransition);

function currentTheme() {
  return choice === 'dark' || (choice !== 'light' && system.matches) ? 'dark' : 'light';
}

function updateSwitch(theme: string) {
  toggle?.setAttribute('aria-checked', String(theme === 'dark'));
  toggle?.setAttribute('title', `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`);
}

function applyPalette(theme: string) {
  if (root.dataset.theme === theme) return;
  // The demo follows this attribute too, without reloading its workspace.
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', theme === 'dark' ? '#040f1d' : '#faf7f1');
}

let frame = 0;
function syncPalette() {
  // Follow the actual fade, including an interrupted trip or a change in motion preference.
  const opacity = Number(getComputedStyle(night!).opacity);
  // On the return trip the sky is already brightening as the new ink paints.
  const dusk = root.dataset.scene === 'dark';
  applyPalette(opacity > (dusk ? 0.5 : 0.6) ? 'dark' : 'light');
  if (opacity === (dusk ? 1 : 0)) {
    root.classList.remove('changing-theme');
  } else {
    frame = requestAnimationFrame(syncPalette);
  }
}

let request = 0;
async function changeTheme() {
  const id = ++request;
  const next = currentTheme();
  updateSwitch(next);
  if (next === root.dataset.scene) return;
  if (night) {
    prepareTransition();
    // Keep the current bridge visible on a cold touch or reduced-motion switch.
    // A stalled request must not block a user's colour preference indefinitely.
    await Promise.race([decodeScenery(next), new Promise(resolve => setTimeout(resolve, 4000))]);
    if (id !== request) return;
  }

  cancelAnimationFrame(frame);
  const animate = !!night && motion.matches && !document.hidden;
  root.classList.toggle('changing-theme', animate);
  root.dataset.scene = next;
  if (animate) syncPalette();
  else applyPalette(next);
}

toggle?.addEventListener('click', () => {
  choice = currentTheme() === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(key, choice);
  } catch {
    /* Still works without storage. */
  }
  void changeTheme();
});
system.addEventListener('change', changeTheme);
window.addEventListener('storage', event => {
  if (event.key === key || event.key === null) {
    choice = event.newValue || 'system';
    void changeTheme();
  }
});
updateSwitch(currentTheme());
