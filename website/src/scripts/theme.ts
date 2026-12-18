const key = 'trestl.website.theme';
const system = matchMedia('(prefers-color-scheme: dark)');
let choice = 'system';
try {
  choice = localStorage.getItem(key) || 'system';
} catch {
  /* Session-only preference. */
}
const toggle = document.querySelector<HTMLButtonElement>('#site-theme');
const motion = matchMedia('(prefers-reduced-motion: no-preference)');
function prepareTransition() {
  if (motion.matches) document.documentElement.classList.add('changing-theme');
}
toggle?.addEventListener('pointerenter', prepareTransition);
toggle?.addEventListener('focus', prepareTransition);
motion.addEventListener('change', () => document.documentElement.classList.remove('changing-theme'));

function currentTheme() {
  return choice === 'dark' || (choice !== 'light' && system.matches) ? 'dark' : 'light';
}

// On a first tap there may have been no hover to warm up the other illustration.
// Decode only the images chosen by the responsive CSS. A slow image must never
// hold up the switch indefinitely.
async function readyForTransition(theme: string) {
  const target = document.querySelector(theme === 'dark' ? '.scenery.night' : '.scenery.day');
  if (!motion.matches || !target) return;
  const sources = [getComputedStyle(target), getComputedStyle(target, '::after')];
  const images = sources.flatMap(style => {
    const url = style.backgroundImage.match(/url\("([^"]+)"\)/)?.[1];
    if (!url) return [];
    const img = new Image();
    img.src = url;
    return [img.decode()];
  });
  await Promise.race([
    Promise.allSettled(images),
    new Promise(resolve => window.setTimeout(resolve, 600)),
  ]);
}

function apply() {
  const theme = currentTheme();
  document.documentElement.dataset.theme = theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', theme === 'dark' ? '#040f1d' : '#faf7f1');
  toggle?.setAttribute('aria-checked', String(theme === 'dark'));
  toggle?.setAttribute('title', `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`);
}
toggle?.addEventListener('click', async () => {
  prepareTransition();
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  choice = next;
  await readyForTransition(next);
  if (choice !== next) return;
  try {
    localStorage.setItem(key, choice);
  } catch {
    /* Still works without storage. */
  }
  apply();
});
system.addEventListener('change', apply);
window.addEventListener('storage', (event) => {
  if (event.key === key || event.key === null) {
    choice = event.newValue || 'system';
    apply();
  }
});
apply();
