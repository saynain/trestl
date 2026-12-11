import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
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

const notVerified = () =>
  new CliError(
    'The program on the port Trestl Desktop recorded did not prove it is Trestl Desktop, so no token was sent. Update and restart Trestl Desktop, then try again.',
    'network_error',
    6,
  );

/** Same derivation as desktopIdentityProof in server/desktop-gateway.ts. */
function identityProof(appSecret: string, port: number, nonce: string) {
  const key = Buffer.from(hkdfSync('sha256', appSecret, '', 'trestl desktop identity v1', 32));
  return createHmac('sha256', key).update(`${port}:${nonce}`).digest();
}

/** Ports this process has already verified, so the MCP bridge asks once, not per message. */
const verified = new Set<string>();

/**
 * Ask the listener on `port` to prove it holds this computer's desktop app-secret (a file
 * only this person can read), before anything is sent to it.
 */
async function verifyDesktop(directory: string, port: number) {
  let secret: string;
  try {
    secret = (await readFile(join(directory, 'app-secret'), 'utf8')).trim();
  } catch {
    throw notRunning();
  }
  if (secret.length < 32) throw notVerified();
  const cacheKey = `${port}:${secret}`;
  if (verified.has(cacheKey)) return;
  const nonce = randomBytes(32).toString('base64url');
  let proof: unknown;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/__desktop/identity`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ nonce }),
    });
    proof = response.ok ? (await response.json())?.proof : undefined;
  } catch {
    throw notRunning();
  }
  const expected = identityProof(secret, port, nonce);
  const given = typeof proof === 'string' ? Buffer.from(proof, 'base64url') : Buffer.alloc(0);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw notVerified();
  verified.add(cacheKey);
}

/**
 * The running desktop app's loopback URL. A token is only ever sent to the live desktop
 * service: the process that recorded the port must still run as this person (a process id
 * that now belongs to another account is refused), and the listener must prove it holds
 * the desktop's app-secret. A stale port someone else took receives nothing.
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
    // EPERM: the id belongs to another account's process, never this person's app.
    process.kill(pid, 0);
  } catch {
    throw notRunning();
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new CliError(
      'Trestl Desktop recorded an invalid port. Restart Trestl, then try again.',
      'protocol_error',
      6,
    );
  await verifyDesktop(directory, port);
  return `http://127.0.0.1:${port}`;
}
