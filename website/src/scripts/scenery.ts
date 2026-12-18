// Use the same source the responsive CSS picked, including the forest on wide screens.
export async function decodeScenery(theme: string) {
  const layer = document.querySelector(theme === 'dark' ? '.scenery.night' : '.scenery.day');
  if (!layer) return;
  const sources = [getComputedStyle(layer, '::after'), getComputedStyle(layer)];
  const images = sources.flatMap(style => {
    const url = style.backgroundImage.match(/url\("([^"]+)"\)/)?.[1];
    if (!url) return [];
    const img = new Image();
    img.fetchPriority = 'high';
    img.src = url;
    return [img.decode()];
  });
  const [bridge] = await Promise.allSettled(images);
  // If the request fails or times out, the engine must never float in an empty sky.
  layer.classList.toggle('loaded', bridge?.status === 'fulfilled');
}
