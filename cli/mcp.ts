import { createInterface } from 'node:readline';
import { secrets } from './auth.js';
import { CliError } from './errors.js';

/**
 * A stdio MCP server for clients that launch local commands. Each JSON-RPC line is
 * forwarded to the installation's /api/v1/mcp endpoint with the saved token, so the
 * token never appears in the agent's configuration. stdout carries only MCP messages.
 */
export async function mcpBridge(serverUrl: () => Promise<string>, token: string): Promise<void> {
  const write = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
  async function forward(line: string) {
    let id: unknown;
    try {
      const message = JSON.parse(line);
      id = Array.isArray(message) ? null : message?.id;
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const fail = (text: string) => {
      let message = text;
      for (const secret of secrets) message = message.split(secret).join('[redacted]');
      // Notifications never receive a response; report their failures on stderr.
      if (id === undefined || id === null) process.stderr.write(`trestl mcp: ${message}\n`);
      else write({ jsonrpc: '2.0', id, error: { code: -32000, message } });
    };
    let url = 'the server';
    let response: Response;
    try {
      url = await serverUrl();
      response = await fetch(`${url}/api/v1/mcp`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(60_000),
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: line,
      });
    } catch (error) {
      return fail(
        error instanceof CliError
          ? error.message
          : `Cannot reach Trestl at ${url}. Check that it is running and reachable.`,
      );
    }
    if (response.status === 202 || response.status === 204) return;
    const text = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return fail(`Trestl returned an invalid MCP response (HTTP ${response.status}).`);
    }
    if (!response.ok) {
      const message = (data as { message?: unknown })?.message;
      return fail(
        `Trestl returned HTTP ${response.status}${typeof message === 'string' ? `: ${message}` : ''}`,
      );
    }
    write(data);
  }
  const pending = new Set<Promise<void>>();
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    const task: Promise<void> = forward(line).finally(() => pending.delete(task));
    pending.add(task);
  }
  await Promise.all(pending);
}
