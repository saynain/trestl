import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mcpApp } from './mcp-fixture.ts';

test('trestl mcp bridges stdio to /mcp for 2025-11-25 and 2026-07-28 clients', async () => {
  const { app, auth } = await mcpApp();
  const config = mkdtempSync(join(tmpdir(), 'trestl-mcp-stdio-'));
  try {
    const url = await app.listen({ host: '127.0.0.1', port: 0 });
    const meta = {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': { name: 'stdio', version: '1' },
      'io.modelcontextprotocol/clientCapabilities': {},
    };
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'cli/index.ts', 'mcp', '--url', url],
      {
        env: {
          ...process.env,
          TRESTL_CONFIG_DIR: config,
          TRESTL_TOKEN: auth.writer.slice('Bearer '.length),
        },
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const answered = async (count: number) => {
      for (let wait = 0; stdout.trim().split('\n').filter(Boolean).length < count; wait++) {
        assert.ok(wait < 300, `no answer: ${stdout} ${stderr}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'stdio', version: '1' },
      },
    });
    await answered(1);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'server/discover', params: { _meta: meta } });
    send({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'list_projects', arguments: {}, _meta: meta },
    });
    send({ jsonrpc: '2.0', id: 5, method: 'initialize', params: {} });
    await answered(5);
    child.stdin.end();
    await once(child, 'exit');
    const messages = new Map(
      stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
        .map((message) => [message.id, message]),
    );
    assert.equal(messages.get(1).result.protocolVersion, '2025-11-25');
    assert.ok(messages.get(2).result.tools.length > 10);
    assert.deepEqual(messages.get(3).result.supportedVersions, ['2026-07-28']);
    assert.equal(messages.get(4).result.structuredContent.data[0].key, 'K8S');
    assert.equal(messages.get(4).result.resultType, 'complete');
    assert.equal(messages.get(5).error.code, -32602, 'JSON-RPC errors are passed through');
    assert.equal(stderr, '');
  } finally {
    await app.close();
    rmSync(config, { recursive: true, force: true });
  }
});
