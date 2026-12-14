import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ACCOUNT_ID } from '../src/auth/identity';
import { PRODUCT_VERSION } from '../src/discovery';
import { logTransportError, mcpHandler } from '../src/mcp/handler';
import { SERVER_INSTRUCTIONS } from '../src/mcp/server';
import { newAccount } from './helpers/api';
import { captureLogs } from './helpers/fetch-mock';
import { callTool, EXPECTED_TOOLS, listTools, MCP_PROTOCOL_VERSION, mcpPost } from './helpers/mcp';
import { ORIGIN, signInWithGitHub } from './helpers/oauth';

const TOOLS_LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

describe('MCP server at /mcp', () => {
  it('answers initialize with the server info and instructions', async () => {
    const { token } = await newAccount();
    const res = await mcpPost(token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'test', version: '0' },
      },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const reply = res.messages.find((m) => m.id === 1);
    expect(reply.result.serverInfo.name).toBe('slingshot');
    expect(reply.result.serverInfo.version).toBe(PRODUCT_VERSION);
    expect(reply.result.instructions).toBe(SERVER_INSTRUCTIONS);
    expect(reply.result.capabilities.tools).toBeDefined();
  });

  it('tools/list without initialize', async () => {
    const { token } = await newAccount();
    const tools = await listTools(token);
    expect(tools.map((t) => t.name).sort()).toEqual(EXPECTED_TOOLS);
    for (const tool of tools) {
      expect(tool.description, tool.name).toBeTruthy();
      expect(tool.inputSchema.type, tool.name).toBe('object');
      expect(JSON.stringify(tool.inputSchema), tool.name).not.toContain('"$ref"');
      expect(tool.annotations?.readOnlyHint, tool.name).toBeDefined();
    }
  });

  it('annotates every tool as read-only, writes or destructive', async () => {
    const { token } = await newAccount();
    const RO = { readOnlyHint: true };
    const C = { readOnlyHint: false, destructiveHint: false };
    const D = { readOnlyHint: false, destructiveHint: true };
    const expected: Record<string, { readOnlyHint: boolean; destructiveHint?: boolean }> = {
      whoami: RO,
      create_link: C,
      create_link_from_template: C,
      get_link: RO,
      update_link: D,
      delete_link: D,
      search_links: RO,
      list_tags: RO,
      delete_tag: D,
      list_templates: RO,
      get_template: RO,
      create_template: C,
      update_template: D,
      delete_template: D,
      list_domains: RO,
      get_domain: RO,
      create_domain: C,
      update_domain: D,
      delete_domain: D,
      list_tokens: RO,
      create_token: C,
      revoke_token: D,
      get_stats: RO,
      top_links: RO,
      not_found_report: RO,
      health_report: RO,
      bulk_dry_run: RO,
      bulk_confirm: D,
      csv_export: RO,
      csv_dry_run: RO,
      open_link_editor: RO,
      preview_open_graph: RO,
    };
    expect(Object.keys(expected).sort()).toEqual(EXPECTED_TOOLS);
    for (const tool of await listTools(token)) {
      const want = expected[tool.name]!;
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(want.readOnlyHint);
      expect(tool.annotations?.destructiveHint, tool.name).toBe(want.destructiveHint);
    }
  });

  it('whoami with an API token', async () => {
    const { accountId, token } = await newAccount();
    const result = await callTool(token, 'whoami');
    expect(result.isError).toBe(false);
    expect(result.structured).toEqual({ accountId, via: 'api_token' });
    expect(result.text[0]).toBe(`Signed in to account ${accountId} with an API token.`);
  });

  it('whoami with an OAuth access token', async () => {
    const { accessToken } = await signInWithGitHub(1001);
    const result = await callTool(accessToken, 'whoami');
    expect(result.isError).toBe(false);
    expect(result.structured.via).toBe('oauth');
    expect(result.structured.accountId).toBe(DEFAULT_ACCOUNT_ID);
    expect(result.text[0]).toBe(`Signed in to account ${DEFAULT_ACCOUNT_ID} with OAuth.`);
  });

  it('answers GET with 405', async () => {
    const { token } = await newAccount();
    const res = await mcpPost(token, null, { method: 'GET' });
    expect(res.status).toBe(405);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('answers POST without a token with 401 and the metadata challenge', async () => {
    const res = await mcpPost(null, TOOLS_LIST);
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain('resource_metadata=');
  });

  it('foreign browser origins are refused', async () => {
    const { token } = await newAccount();
    const foreign = await mcpPost(token, TOOLS_LIST, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(foreign.status).toBe(403);
    const inspector = await mcpPost(token, TOOLS_LIST, {
      headers: { Origin: 'http://localhost:6274' },
    });
    expect(inspector.status).toBe(200);
  });

  it('answers 401 when called without auth props', async () => {
    const ctx = createExecutionContext();
    (ctx as unknown as { props: unknown }).props = {};
    const res = await mcpHandler.fetch(
      new Request(`${ORIGIN}/mcp`, { method: 'POST', body: JSON.stringify(TOOLS_LIST) }),
      env,
      ctx,
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain('resource_metadata=');
  });
});

describe('logTransportError', () => {
  it('logs the error name only', () => {
    const logs = captureLogs();
    logTransportError(new RangeError('slt_secret detail'));
    expect(logs.text()).toContain('mcp transport error');
    expect(logs.text()).toContain('RangeError');
    expect(logs.text()).not.toContain('slt_secret');
  });
});
