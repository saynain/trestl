import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
const docker = promisify(execFile);
const receiver = `
  import {createApp} from './server/app.ts';
  const app=await createApp({integrations:process.argv[1]==='git'});
  process.once('disconnect',async()=>{await app.close()});
  process.send(await app.listen({host:'127.0.0.1',port:0}));
`;

export async function withPostgres(fn: () => Promise<void>) {
  const password = randomBytes(24).toString('hex');
  const { stdout } = await docker(
    'docker',
    [
      'run',
      '-d',
      '--rm',
      '-p',
      '127.0.0.1::5432',
      '--tmpfs',
      '/var/lib/postgresql/data',
      '-e',
      'POSTGRES_PASSWORD',
      'postgres:17',
    ],
    { env: { ...process.env, POSTGRES_PASSWORD: password } },
  );
  const container = stdout.trim();
  try {
    const run = async (...args: string[]) =>
      (await docker('docker', ['exec', container, ...args])).stdout;
    for (let i = 0; i < 100; i++) {
      try {
        await run('pg_isready', '-h', '127.0.0.1', '-U', 'postgres');
        break;
      } catch {
        await delay(100);
      }
    }
    const address = (await docker('docker', ['port', container, '5432/tcp'])).stdout.trim();
    assert.match(address, /^127\.0\.0\.1:\d+$/);
    process.env.DATABASE_URL = `postgresql://postgres:${password}@${address}/postgres`;
    process.env.AUTH_MODE = 'local';
    process.env.MCP_ACTIVITY_READS = 'true';
    process.env.SECURE_COOKIES = 'false';
    delete process.env.APP_ORIGIN;
    await fn();
  } finally {
    await docker('docker', ['stop', container]);
  }
}

export async function startReplica(integrations = false) {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', receiver, integrations ? 'git' : 'local'],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  );
  const exited = once(child, 'exit');
  const [origin] = await Promise.race([
    once(child, 'message'),
    exited.then(() => {
      throw Error('Receiver exited during startup');
    }),
  ]);

  return { child, exited, origin: origin as string };
}
