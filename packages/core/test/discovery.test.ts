import { describe, expect, it } from 'vitest';
import {
  ADMIN_PATHS,
  API_CATALOG_CONTENT_TYPE,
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
