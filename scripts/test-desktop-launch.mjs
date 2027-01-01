/**
 * Opens an installed Trestl Desktop as a person would and waits until its window has loaded the
 * workspace. test-desktop-package.mjs checks the bundled service; only this test starts the
 * native window, on the webview that the system brings.
 *
 *   node scripts/test-desktop-launch.mjs <executable> [screenshot.png]
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const opened = 'The window has opened the workspace.'; // desktop/server.ts
const identifier = 'app.trestl.desktop';
const [executable, screenshot] = process.argv.slice(2);
if (!executable) throw new Error('Usage: test-desktop-launch.mjs <executable> [screenshot.png]');

// Linux can keep the data apart. macOS and Windows always use the account's own folder, so the
// test runs there only on a CI machine, never beside somebody's work.
const linux = process.platform === 'linux';
if (!linux && !process.env.CI)
  throw new Error('This test uses the real Trestl data folder on this system. Run it on CI.');
const home = linux ? await mkdtemp(join(tmpdir(), 'trestl-launch-')) : undefined;
const data = join(
  home
    ? join(home, 'data')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library/Application Support')
      : process.env.APPDATA,
  identifier,
);
const env = home
  ? {
      ...process.env,
      XDG_DATA_HOME: join(home, 'data'),
      XDG_CONFIG_HOME: join(home, 'config'),
      XDG_CACHE_HOME: join(home, 'cache'),
    }
  : process.env;

const log = () => readFile(join(data, 'desktop.log'), 'utf8').catch(() => '');
const exists = (path) =>
  stat(path).then(
    () => true,
    () => false,
  );
async function until(what, seconds, check) {
  const end = Date.now() + seconds * 1000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`${what} took more than ${seconds} seconds`);
    await sleep(100);
  }
}
/** A picture of the screen for whoever reads the result. It proves nothing by itself. */
async function picture(path) {
  await mkdir(dirname(path), { recursive: true });
  const commands = {
    darwin: ['screencapture', ['-x', path]],
    linux: ['import', ['-window', 'root', path]],
    win32: [
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
         $area = [System.Windows.Forms.SystemInformation]::VirtualScreen
         $image = New-Object System.Drawing.Bitmap $area.Width, $area.Height
         [System.Drawing.Graphics]::FromImage($image).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
         $image.Save('${path.replaceAll("'", "''")}')`,
      ],
    ],
  };
  try {
    execFileSync(...commands[process.platform], { stdio: 'inherit', timeout: 30_000 });
  } catch (error) {
    console.warn(`No screenshot: ${error.message}`);
  }
}

const started = Date.now();
// An AppImage starts the application as its child, so Linux signals the whole group.
const app = spawn(resolve(executable), [], {
  env,
  stdio: ['ignore', 'inherit', 'inherit'],
  detached: linux,
});
const signal = (name) => (linux ? process.kill(-app.pid, name) : app.kill(name));
const exit = once(app, 'exit');
let ended;
exit.then(
  ([code, name]) => (ended = `${code ?? name}`),
  (error) => (ended = error.message),
);
try {
  await until('Opening the workspace', 90, async () => {
    if (ended) throw new Error(`Trestl ended too early: ${ended}`);
    return (await log()).includes(opened);
  });
  console.log(`The window opened the workspace after ${Date.now() - started} ms.`);
  await sleep(3000);
  if (screenshot) await picture(resolve(screenshot));
  assert.equal(ended, undefined, 'Trestl keeps running');
  assert.ok(await exists(join(data, 'desktop.lock')), 'The database is in use while it is open');
  // Ask it to close, as the system does at the end of a session.
  if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(app.pid)]);
  else signal('SIGTERM');
  await until('Closing', 30, () => ended !== undefined);
  await until(
    'Releasing the database',
    30,
    async () => !(await exists(join(data, 'desktop.lock'))),
  );
  console.log('Trestl closed and released its database.');
} catch (error) {
  console.error(`desktop.log:\n${await log()}`);
  if (screenshot) await picture(resolve(screenshot));
  throw error;
} finally {
  if (ended === undefined) signal('SIGKILL');
  if (home) await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
