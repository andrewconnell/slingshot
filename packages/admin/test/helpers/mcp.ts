import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import worker from '../../src/index';
import { ORIGIN } from './oauth';

// The protocol version the tests speak: the stateless (legacy) lane,
// which answers tools/call without an initialize first.
export const MCP_PROTOCOL_VERSION = '2025-11-25';

// Every tool the server lists, sorted. Each task that adds tools
// appends their names here.
export const EXPECTED_TOOLS: string[] = [
  'bulk_confirm',
  'bulk_dry_run',
  'create_domain',
  'create_link',
  'create_link_from_template',
  'create_template',
  'create_token',
  'csv_dry_run',
  'csv_export',
  'delete_domain',
  'delete_link',
  'delete_tag',
  'delete_template',
  'get_domain',
  'get_link',
  'get_stats',
  'get_template',
  'health_report',
  'list_domains',
  'list_tags',
  'list_templates',
  'list_tokens',
  'not_found_report',
  'open_link_editor',
  'preview_open_graph',
  'revoke_token',
  'search_links',
  'top_links',
  'update_domain',
  'update_link',
  'update_template',
  'whoami',
];

// The JSON-RPC messages of a response body: one JSON message, every SSE
// `data:` line, or none for an empty body.
// reason: tests read arbitrary JSON-RPC messages
function messagesOf(contentType: string | null, text: string): any[] {
  if (text === '') {
    return [];
  }
  if (contentType?.includes('text/event-stream') === true) {
    return text
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice('data:'.length).trim())
      .filter((data) => data !== '')
      .map((data) => JSON.parse(data));
  }
  return [JSON.parse(text)];
}

// One request to /mcp through the whole Worker (host gate, OAuth
// provider, guardApi, the MCP handler). Reads the whole body first,
// then waits for every waitUntil task, such as a scheduled KV
// reconcile, so that work finishes inside the test.
export async function mcpPost(
  token: string | null,
  message: unknown,
  options: { headers?: Record<string, string>; method?: string; envOverride?: Partial<Env> } = {},
): Promise<{
  status: number;
  headers: Headers;
  // reason: tests read arbitrary JSON-RPC messages
  messages: any[];
}> {
  const method = options.method ?? 'POST';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
    ...options.headers,
  };
  if (token !== null) {
    headers.Authorization = `Bearer ${token}`;
  }
  const hasBody = method !== 'GET' && method !== 'HEAD';
  // the type worker.fetch expects; an inline new Request infers it
  const request: Request<unknown, IncomingRequestCfProperties> = new Request(`${ORIGIN}/mcp`, {
    method,
    headers,
    body: hasBody ? JSON.stringify(message) : undefined,
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(request, { ...env, ...options.envOverride }, ctx);
  const text = await res.text();
  await waitOnExecutionContext(ctx);
  return {
    status: res.status,
    headers: res.headers,
    messages: messagesOf(res.headers.get('Content-Type'), text),
  };
}

// Calls one tool (tools/call, id 1) and returns its result. rpcError is
// set when the SDK answers a JSON-RPC error instead of a tool result,
// for example for input that fails the tool's schema.
export async function callTool(
  token: string,
  name: string,
  args: Record<string, unknown> = {},
  envOverride?: Partial<Env>,
): Promise<{
  isError: boolean;
  // reason: tests read arbitrary structured content
  structured: any;
  text: string[];
  rpcError: { code: number; message: string } | null;
}> {
  const res = await mcpPost(
    token,
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    { envOverride },
  );
  const reply = res.messages.find((m) => m.id === 1);
  if (reply === undefined) {
    throw new Error(`callTool ${name}: no reply (status ${res.status})`);
  }
  if (reply.error !== undefined) {
    return {
      isError: true,
      structured: undefined,
      text: [],
      rpcError: { code: reply.error.code, message: reply.error.message },
    };
  }
  const result = reply.result;
  return {
    isError: result.isError === true,
    structured: result.structuredContent,
    text: (result.content ?? [])
      .filter((c: { type: string }) => c.type === 'text')
      .map((c: { text: string }) => c.text),
    rpcError: null,
  };
}

// The tools the server lists (tools/list, id 1).
export async function listTools(
  token: string,
  // reason: tests read arbitrary JSON Schema, annotations and _meta
): Promise<
  Array<{ name: string; description?: string; inputSchema: any; annotations?: any; _meta?: any }>
> {
  const res = await mcpPost(token, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const reply = res.messages.find((m) => m.id === 1);
  if (reply === undefined || reply.result === undefined) {
    throw new Error(`listTools: no result (status ${res.status})`);
  }
  return reply.result.tools;
}

// The resources the server lists (resources/list, id 1).
export async function listResources(
  token: string,
  // reason: tests read arbitrary resource metadata and _meta
): Promise<
  Array<{ uri: string; name: string; mimeType?: string; _meta?: any; [key: string]: any }>
> {
  const res = await mcpPost(token, { jsonrpc: '2.0', id: 1, method: 'resources/list', params: {} });
  const reply = res.messages.find((m) => m.id === 1);
  if (reply === undefined || reply.result === undefined) {
    throw new Error(`listResources: no result (status ${res.status})`);
  }
  return reply.result.resources;
}

// Reads one resource (resources/read, id 1) and returns its contents.
export async function readResource(
  token: string,
  uri: string,
  // reason: tests read arbitrary resource contents and _meta
): Promise<Array<{ uri: string; mimeType?: string; text?: string; _meta?: any }>> {
  const res = await mcpPost(token, {
    jsonrpc: '2.0',
    id: 1,
    method: 'resources/read',
    params: { uri },
  });
  const reply = res.messages.find((m) => m.id === 1);
  if (reply === undefined || reply.result === undefined) {
    throw new Error(`readResource: no result (status ${res.status})`);
  }
  return reply.result.contents;
}
