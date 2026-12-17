import { exports } from 'cloudflare:workers';
import {
  AI_CATALOG_PATHS,
  aiCatalog,
  apiCatalog,
  API_CATALOG_CONTENT_TYPE,
} from '@andrewconnell/slingshot-core';
import { describe, expect, it } from 'vitest';
import { version } from '../../../package.json';
import { openApiDocument, serverCard } from '../src/discovery';
import { ORIGIN } from './helpers/oauth';

const CARD = '/.well-known/mcp/server-card.json';
const CATALOG = '/.well-known/api-catalog';
const OPENAPI = '/openapi.json';

function get(path: string, init: RequestInit = {}): Promise<Response> {
  return exports.default.fetch(`${ORIGIN}${path}`, init);
}

describe('discovery routes', () => {
  it.each<[string, string]>([
    [CARD, 'application/json'],
    [CATALOG, API_CATALOG_CONTENT_TYPE],
    [OPENAPI, 'application/json'],
    ...AI_CATALOG_PATHS.map((path): [string, string] => [path, 'application/json']),
  ])('serves %s publicly with CORS and caching', async (path, contentType) => {
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain(contentType);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
  });

  it.each([CARD, CATALOG, OPENAPI, ...AI_CATALOG_PATHS])('answers HEAD %s without a body', async (path) => {
    const res = await get(path, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it.each([CARD, CATALOG, OPENAPI, ...AI_CATALOG_PATHS])('answers a CORS preflight for %s', async (path) => {
    const res = await get(path, {
      method: 'OPTIONS',
      headers: { Origin: 'https://agent.example', 'Access-Control-Request-Method': 'GET' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('serves the server card with the root package version', async () => {
    const body = await (await get(CARD)).json();
    expect(body).toEqual(serverCard(ORIGIN));
    expect((body as { serverInfo: { version: string } }).serverInfo.version).toBe(version);
  });

  it('serves core api-catalog and links to itself', async () => {
    const res = await get(CATALOG);
    expect(res.headers.get('Link')).toBe(`<${ORIGIN}/.well-known/api-catalog>; rel="api-catalog"`);
    const catalog = (await res.json()) as ReturnType<typeof apiCatalog>;
    expect(catalog).toEqual(apiCatalog('example.test'));
  });

  it.each(AI_CATALOG_PATHS)('serves the core AI catalog at %s', async (path) => {
    const catalog = await (await get(path)).json();
    expect(catalog).toEqual(aiCatalog('example.test'));
  });

  it('the AI catalog names only documents that exist', async () => {
    const catalog = aiCatalog('example.test');
    for (const entry of catalog.entries) {
      expect((await get(new URL(entry.url).pathname)).status).toBe(200);
    }
    expect((await get('/.well-known/ai-catalog.json/x')).status).toBe(404);
  });

  it('advertises only documents and endpoints that exist', async () => {
    const catalog = apiCatalog('example.test');
    const anchors = new Set<string>();
    for (const entry of catalog.linkset) {
      anchors.add(new URL(entry.anchor).pathname);
      for (const desc of entry['service-desc']) {
        expect((await get(new URL(desc.href).pathname)).status).toBe(200);
      }
    }
    expect(anchors).toEqual(new Set(['/api', '/mcp']));
    for (const path of anchors) {
      expect((await get(path)).status).toBe(401);
    }
  });

  it('leaves the provider metadata documents alone', async () => {
    expect((await get('/.well-known/oauth-authorization-server')).status).toBe(200);
    expect((await get('/.well-known/oauth-protected-resource')).status).toBe(200);
  });
});

describe('OpenAPI document', () => {
  it('describes the API and its components', async () => {
    const doc = (await (await get(OPENAPI)).json()) as {
      openapi: string;
      info: { version: string };
      servers: Array<{ url: string }>;
      security: unknown[];
      paths: Record<string, Record<string, unknown>>;
      components: {
        schemas: Record<string, unknown>;
        securitySchemes: Record<string, Record<string, unknown>>;
      };
    };
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info.version).toBe(version);
    expect(doc.servers).toEqual([{ url: ORIGIN }]);
    expect(doc.security).toEqual([{ oauth2: ['admin'] }, { apiToken: [] }]);
    expect(Object.keys(doc.paths['/api/me']!)).toEqual(['get']);
    expect(Object.keys(doc.paths['/api/tokens']!).sort()).toEqual(['get', 'post']);
    expect(Object.keys(doc.paths['/api/tokens/{id}']!)).toEqual(['delete']);
    expect(Object.keys(doc.components.schemas).sort()).toEqual(
      expect.arrayContaining(['CreateTokenBody', 'CreatedToken', 'Error', 'Token']),
    );
    const oauth2 = doc.components.securitySchemes.oauth2 as {
      type: string;
      flows: { authorizationCode: { authorizationUrl: string; tokenUrl: string; scopes: object } };
    };
    expect(oauth2.type).toBe('oauth2');
    expect(oauth2.flows.authorizationCode.authorizationUrl).toBe(`${ORIGIN}/authorize`);
    expect(oauth2.flows.authorizationCode.tokenUrl).toBe(`${ORIGIN}/oauth/token`);
    expect(oauth2.flows.authorizationCode.scopes).toEqual({ admin: 'Full access to the account' });
    expect(doc.components.securitySchemes.apiToken).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });
  });

  it('builds equal documents on every call', () => {
    expect(openApiDocument(ORIGIN)).toEqual(openApiDocument(ORIGIN));
  });
});
