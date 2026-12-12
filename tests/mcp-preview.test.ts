/**
 * The MCP app preview harness (scripts/mcp-app-preview.mjs) holds a real token in live mode,
 * so only its own page may drive it: not another site, and not a DNS-rebinding page.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/mcp-app-preview.mjs', import.meta.url));

function raw(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
) {
  return new Promise<{ status: number; body: string; headers: IncomingHttpHeaders }>(
    (done, fail) => {
      const req = request(
        { host: '127.0.0.1', port, method, path, setHost: false, headers },
        (res) => {
          let text = '';
          res.on('data', (chunk) => (text += chunk));
          res.on('end', () => done({ status: res.statusCode!, body: text, headers: res.headers }));
        },
      );
      req.on('error', fail);
      req.end(body);
    },
  );
}

async function start(args: string[], env: Record<string, string> = {}) {
  const port = 46000 + Math.floor(Math.random() * 2000);
  const child = spawn(process.execPath, [script, ...args, '--port', String(port)], {
    env: { ...process.env, TRESTL_TOKEN: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`harness did not start: ${output}`)), 10000);
    child.stdout.on('data', () => {
      if (output.includes('MCP app preview on')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  return { port, child, output: () => output };
}

test('the preview harness answers only its own page on 127.0.0.1', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trestl-preview-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A live MCP server that records what the harness sends.
  const seen: string[] = [];
  const upstream = createServer((req, res) => {
    seen.push(String(req.headers.authorization));
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const id = JSON.parse(body).id;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [] } }));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => upstream.close());
  const mcpUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/mcp`;
  const harness = await start(['--url', mcpUrl], { TRESTL_TOKEN: 'env-token' });
  t.after(() => harness.child.kill());
  const { port } = harness;
  assert.match(harness.output(), /on http:\/\/127\.0\.0\.1:/);

  const own = `127.0.0.1:${port}`;
  const page = await raw(port, 'GET', '/', { host: own });
  assert.equal(page.status, 200);
  const key = /"key":"([A-Za-z0-9_-]+)"/.exec(page.body)?.[1];
  assert.ok(key, 'the page carries its key');
  assert.equal((await raw(port, 'GET', '/', { host: `localhost:${port}` })).status, 200);

  const call = JSON.stringify({ method: 'tools/list', params: {} });
  const post = (headers: Record<string, string>) =>
    raw(port, 'POST', '/rpc', { 'content-type': 'application/json', ...headers }, call);
  // DNS rebinding: Host and Origin agree with each other, but name another host.
  const rebind = `rebind.example:${port}`;
  assert.equal((await raw(port, 'GET', '/', { host: rebind })).status, 403);
  assert.equal(
    (await post({ host: rebind, origin: `http://${rebind}`, 'x-preview-key': key })).status,
    403,
  );
  // Another site, a missing Origin, a missing or wrong key.
  assert.equal(
    (await post({ host: own, origin: 'http://evil.example', 'x-preview-key': key })).status,
    403,
  );
  assert.equal((await post({ host: own, 'x-preview-key': key })).status, 403);
  assert.equal((await post({ host: own, origin: `http://${own}` })).status, 403);
  assert.equal(
    (await post({ host: own, origin: `http://${own}`, 'x-preview-key': `${key}x` })).status,
    403,
  );
  assert.equal(
    (await raw(port, 'POST', '/control', { host: own, origin: `http://${own}` }, '{}')).status,
    403,
  );
  assert.equal(seen.length, 0, 'nothing reached the MCP server');
  // The page itself works, with the token from the environment.
  const ok = await post({ host: own, origin: `http://${own}`, 'x-preview-key': key });
  assert.equal(ok.status, 200, ok.body);
  assert.ok(seen.length > 0 && seen.every((value) => value === 'Bearer env-token'));

  // --host is gone; --token still works but warns that others can read it.
  const refused = spawn(process.execPath, [script, '--url', mcpUrl, '--host', '0.0.0.0']);
  assert.notEqual(await new Promise((resolve) => refused.on('exit', resolve)), 0);
  const flagged = await start(['--url', mcpUrl, '--token', 'flag-token']);
  t.after(() => flagged.child.kill());
  assert.match(flagged.output(), /--token is visible to other people/);
});
