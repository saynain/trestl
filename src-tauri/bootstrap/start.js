// main.rs opens this page again with a reason when the local service could not start or ended.
const query = new URLSearchParams(window.location.search);
const when = query.get('stopped');
if (when) {
  const byId = (id) => document.getElementById(id);
  const act = (action) => window.__TAURI__.core.invoke('window_action', { action });
  byId('title').textContent =
    when === 'start' ? 'Trestl could not start' : 'Trestl stopped unexpectedly';
  byId('reason').textContent = query.get('reason');
  byId('data').addEventListener('click', () => void act('data'));
  byId('quit').addEventListener('click', () => void act('close'));
  byId('opening').hidden = true;
  byId('stopped').hidden = false;
  byId('quit').focus();
}
