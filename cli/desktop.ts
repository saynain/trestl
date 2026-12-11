import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CliError } from './errors.js';

/** Trestl Desktop's data folder (Tauri app-data directory for app.trestl.desktop). */
export function desktopDataDir(): string {
  if (process.env.TRESTL_DESKTOP_DATA_DIR) return process.env.TRESTL_DESKTOP_DATA_DIR;
  const id = 'app.trestl.desktop';
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', id);
  if (process.platform === 'win32')
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), id);
  return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), id);
}

const notRunning = () =>
  new CliError(
    'Trestl Desktop is not running on this computer. Open it, then try again.',
    'network_error',
    6,
  );

/**
 * The running desktop app's loopback URL. A token is only ever sent to the port that the
 * live desktop service recorded: never to a stale port another process may have taken.
 */
export async function desktopUrl(): Promise<string> {
  const directory = desktopDataDir();
  let pid: number, port: number;
  try {
    [pid, port] = await Promise.all(
      ['desktop.lock', 'port'].map(async (name) =>
        Number((await readFile(join(directory, name), 'utf8')).trim()),
      ),
    );
  } catch {
    throw notRunning();
  }
  if (!Number.isSafeInteger(pid) || pid <= 0) throw notRunning();
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw notRunning();
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new CliError(
      'Trestl Desktop recorded an invalid port. Restart Trestl, then try again.',
      'protocol_error',
      6,
    );
  return `http://127.0.0.1:${port}`;
}
