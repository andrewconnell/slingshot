import { describe, expect, it } from 'vitest';
import {
  ADMIN_PATHS,
  AGENT_SVCB_VALUE,
  AI_CATALOG_PATHS,
  AI_CATALOG_SPEC_VERSION,
  API_CATALOG_CONTENT_TYPE,
  agentRecordValue,
  agentRecords,
  aiCatalog,
  apiCatalog,
  isHostname,
} from '../src/discovery';

describe('apiCatalog', () => {
  it('points at the admin API and MCP descriptions', () => {
    expect(apiCatalog('links.example.com')).toEqual({
      linkset: [
        {
          anchor: 'https://links.example.com/api',
          'service-desc': [
            {
              href: 'https://links.example.com/openapi.json',
              type: 'application/vnd.oai.openapi+json',
            },
          ],
        },
        {
          anchor: 'https://links.example.com/mcp',
          'service-desc': [
            {
              href: 'https://links.example.com/.well-known/mcp/server-card.json',
              type: 'application/json',
            },
          ],
        },
      ],
    });
  });
});

describe('constants', () => {
  it('fixes the admin paths and the catalog content type', () => {
    expect(ADMIN_PATHS).toEqual({
      api: '/api',
      openapi: '/openapi.json',
      mcp: '/mcp',
      mcpServerCard: '/.well-known/mcp/server-card.json',
    });
    expect(API_CATALOG_CONTENT_TYPE).toBe(
      'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
    );
  });
});

describe('isHostname', () => {
  it.each(['links.example.com', 'a.b', 'a-b.example.com', '1.example.com'])(
    'accepts %s',
    (value) => {
      expect(isHostname(value)).toBe(true);
    },
  );

  it.each([
    ['empty', ''],
    ['one label', 'localhost'],
    ['uppercase', 'Links.example.com'],
    ['trailing dot', 'links.example.com.'],
    ['label starting with a hyphen', '-a.example.com'],
    ['label ending with a hyphen', 'a-.example.com'],
    ['underscore', 'a_b.example.com'],
    ['path', 'links.example.com/x'],
    ['empty label', 'a..example.com'],
    ['64-character label', `${'a'.repeat(64)}.example.com`],
    ['total length over 253', `${'a'.repeat(60)}.`.repeat(5) + 'com'],
  ])('rejects %s', (_name, value) => {
    expect(isHostname(value)).toBe(false);
  });

  it('accepts a 63-character label', () => {
    expect(isHostname(`${'a'.repeat(63)}.example.com`)).toBe(true);
  });
});

describe('aiCatalog', () => {
  it('describes the MCP server and the REST API of the admin host', () => {
    expect(aiCatalog('links.example.com')).toEqual({
      specVersion: '0.9',
      host: {
        displayName: 'Slingshot',
        identifier: 'links.example.com',
        documentationUrl: 'https://github.com/andrewconnell/slingshot#readme',
      },
      entries: [
        {
          identifier: 'urn:air:links.example.com:slingshot:mcp',
          displayName: 'Slingshot MCP server',
          description:
            'Create, edit, search and report on shortlinks. Sign-in is limited to identities on the instance allow-list.',
          type: 'application/mcp-server-card+json',
          url: 'https://links.example.com/.well-known/mcp/server-card.json',
          representativeQueries: [
            'Create a shortlink for this URL',
            'How many clicks did this shortlink get last month?',
            'Change the destination of a shortlink',
          ],
        },
        {
          identifier: 'urn:air:links.example.com:slingshot:api',
          displayName: 'Slingshot REST API',
          description: 'OpenAPI 3.1 description of the Slingshot admin REST API.',
          type: 'application/vnd.oai.openapi+json',
          url: 'https://links.example.com/openapi.json',
          representativeQueries: [
            'Where is the OpenAPI description of this shortlink service?',
            'Which REST endpoints manage shortlinks?',
            'How do I call the shortlink API with a token?',
          ],
        },
      ],
    });
  });

  it('keeps every entry within the AI Catalog rules', () => {
    const paths: string[] = [ADMIN_PATHS.mcpServerCard, ADMIN_PATHS.openapi];
    for (const entry of aiCatalog('links.example.com').entries) {
      expect(entry.identifier).toMatch(/^urn:air:[^:]+:[^:]+:[^:]+$/);
      expect(Object.keys(entry).filter((k) => k === 'url' || k === 'data')).toHaveLength(1);
      expect(entry.representativeQueries.length).toBeGreaterThanOrEqual(2);
      expect(entry.representativeQueries.length).toBeLessThanOrEqual(5);
      expect(entry.url.startsWith('https://links.example.com/')).toBe(true);
      expect(paths).toContain(new URL(entry.url).pathname);
    }
  });

  it('names the catalog paths and spec version', () => {
    expect(AI_CATALOG_PATHS).toEqual(['/.well-known/ai-catalog.json', '/.well-known/ard.json']);
    expect(AI_CATALOG_SPEC_VERSION).toBe('0.9');
  });
});

describe('agentRecords', () => {
  const svcb = (name: string) => ({
    type: 'SVCB',
    name,
    priority: 1,
    target: 'links.example.com',
    value: 'alpn="h2,h3" port=443',
  });

  it('builds the DNS-AID record set for a hostname', () => {
    expect(AGENT_SVCB_VALUE).toBe('alpn="h2,h3" port=443');
    expect(agentRecords('aconn.me', 'links.example.com')).toEqual([
      svcb('_index._agents.aconn.me'),
      svcb('_mcp._agents.aconn.me'),
      {
        type: 'TXT',
        name: '_catalog._agents.aconn.me',
        text: 'url=https://aconn.me/.well-known/ai-catalog.json',
      },
    ]);
  });

  it('points the catalog record at the hostname itself', () => {
    expect(agentRecords('links.example.com', 'links.example.com')[2]).toMatchObject({
      text: 'url=https://links.example.com/.well-known/ai-catalog.json',
    });
    expect(agentRecords('aka.codedeploygo.live', 'links.example.com')[0]).toMatchObject({
      name: '_index._agents.aka.codedeploygo.live',
    });
  });

  it('renders each record as its content value', () => {
    const [index, mcp, catalog] = agentRecords('aconn.me', 'links.example.com');
    expect(agentRecordValue(index!)).toBe('1 links.example.com. alpn="h2,h3" port=443');
    expect(agentRecordValue(mcp!)).toBe('1 links.example.com. alpn="h2,h3" port=443');
    expect(agentRecordValue(catalog!)).toBe('url=https://aconn.me/.well-known/ai-catalog.json');
  });
});
