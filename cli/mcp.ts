import { createInterface } from 'node:readline';
import { secrets } from './auth.js';
import { CliError } from './errors.js';

const modernMeta = 'io.modelcontextprotocol/protocolVersion';
/** Request methods whose target the 2026-07-28 transport repeats in an `Mcp-Name` header. */
const nameSource: Record<string, string> = {
  'tools/call': 'name',
  'prompts/get': 'name',
  'resources/read': 'uri',
};
/** Header-safe value: printable ASCII as is, anything else in the Base64 sentinel form. */
const headerValue = (value: string) =>
  /^[\x20-\x7e]*$/.test(value) && value.trim() === value
    ? value
    : `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=`;

/**
 * A stdio MCP server for clients that launch local commands. Each JSON-RPC line is
 * forwarded to the installation's /mcp endpoint with the saved token, so the token never
 * appears in the agent's configuration. stdout carries only MCP messages.
 *
 * The bridge adds the HTTP headers the Streamable HTTP transport expects: the protocol
 * version negotiated by `initialize` (2025 revisions), or for 2026-07-28 messages the
 * version, method and name each message carries.
 */
export async function mcpBridge(serverUrl: () => Promise<string>, token: string): Promise<void> {
  const write = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
  let negotiated: string | undefined;
  /** Installations older than the /mcp route serve only the /api/v1/mcp alias. */
  let path = '/mcp';
  async function forward(line: string) {
    let id: unknown;
    let message: any;
    try {
      message = JSON.parse(line);
      id = Array.isArray(message) ? null : message?.id;
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const fail = (text: string) => {
      let error = text;
      for (const secret of secrets) error = error.split(secret).join('[redacted]');
      // Notifications never receive a response; report their failures on stderr.
      if (id === undefined || id === null) process.stderr.write(`trestl mcp: ${error}\n`);
      else write({ jsonrpc: '2.0', id, error: { code: -32000, message: error } });
    };
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    const method = typeof message?.method === 'string' ? message.method : undefined;
    const claimed = message?.params?._meta?.[modernMeta];
    if (typeof claimed === 'string' && method) {
      headers['MCP-Protocol-Version'] = claimed;
      headers['Mcp-Method'] = method;
      const name = message.params?.[nameSource[method]];
      if (typeof name === 'string') headers['Mcp-Name'] = headerValue(name);
    } else if (negotiated && method !== 'initialize') headers['MCP-Protocol-Version'] = negotiated;
    let url = 'the server';
    let response: Response;
    try {
      url = await serverUrl();
      const send = () =>
        fetch(`${url}${path}`, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(60_000),
          headers,
          body: line,
        });
      response = await send();
      if (response.status === 404 && path === '/mcp') {
        path = '/api/v1/mcp';
        response = await send();
      }
    } catch (error) {
      return fail(
        error instanceof CliError
          ? error.message
          : `Cannot reach Trestl at ${url}. Check that it is running and reachable.`,
      );
    }
    if (response.status === 202 || response.status === 204) return;
    const text = await response.text();
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      return fail(`Trestl returned an invalid MCP response (HTTP ${response.status}).`);
    }
    // A JSON-RPC error for this request (invalid params, unsupported version) goes back as is.
    if (response.status === 400 && data?.jsonrpc === '2.0' && data.error && data.id === id) {
      write(data);
      return;
    }
    if (!response.ok) {
      const detail = data?.error?.message ?? data?.message;
      const hint =
        response.status === 401
          ? ' Sign in again with trestl login.'
          : response.status === 403 && /read-only/i.test(String(detail))
            ? ' This token is read-only.'
            : '';
      return fail(
        `Trestl returned HTTP ${response.status}${typeof detail === 'string' ? `: ${detail}` : ''}${hint}`,
      );
    }
    if (method === 'initialize' && typeof data?.result?.protocolVersion === 'string')
      negotiated = data.result.protocolVersion;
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
