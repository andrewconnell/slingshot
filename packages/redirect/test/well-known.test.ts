import {
  aiCatalog,
  API_CATALOG_CONTENT_TYPE,
  apiCatalog,
} from '@andrewconnell/slingshot-core';
import { describe, expect, it } from 'vitest';
import { call } from './helpers';

describe('/.well-known/api-catalog', () => {
  it.each(['/.well-known/api-catalog', '/.well-known/api-catalog/'])(
    'serves the catalog at %s',
    async (path) => {
      const { res, points } = await call(`https://aconn.me${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe(API_CATALOG_CONTENT_TYPE);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual(apiCatalog('links.example.com'));
      expect(points).toEqual([]);
    },
  );

  it('answers HEAD with the same content type', async () => {
    const { res } = await call('https://aconn.me/.well-known/api-catalog', {
      method: 'HEAD',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(API_CATALOG_CONTENT_TYPE);
  });

  it.each(['', 'links.example.com/x'])(
    'answers 404 when the admin hostname is %j',
    async (hostname) => {
      const { res } = await call(
        'https://aconn.me/.well-known/api-catalog',
        undefined,
        { CLOUDFLARE_WORKER_ADMIN_HOSTNAME: hostname },
      );
      expect(res.status).toBe(404);
    },
  );
});

describe('the AI catalog', () => {
  it.each([
    '/.well-known/ai-catalog.json',
    '/.well-known/ai-catalog.json/',
    '/.well-known/ard.json',
  ])('serves the catalog at %s', async (path) => {
    const { res, points } = await call(`https://aconn.me${path}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual(aiCatalog('links.example.com'));
    expect(points).toEqual([]);
  });

  it('answers HEAD with the same content type', async () => {
    const { res } = await call('https://aconn.me/.well-known/ai-catalog.json', {
      method: 'HEAD',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
  });

  it.each(['', 'links.example.com/x'])(
    'answers 404 when the admin hostname is %j',
    async (hostname) => {
      const { res } = await call(
        'https://aconn.me/.well-known/ai-catalog.json',
        undefined,
        { CLOUDFLARE_WORKER_ADMIN_HOSTNAME: hostname },
      );
      expect(res.status).toBe(404);
    },
  );
});

describe('other /.well-known paths', () => {
  it.each([
    '/.well-known/ai-catalog.json/x',
    '/.well-known/ard.json/x',
    '/.well-known/security.txt',
    '/.well-known/api-catalog/x',
    '/.well-known',
    '/.well-known/',
  ])('answers 404 HTML for %s', async (path) => {
    const { res, points } = await call(`https://aconn.me${path}`);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(await res.text()).toContain('<h1>Not found</h1>');
    expect(points).toEqual([]);
  });
});

describe('methods', () => {
  it('answers POST with 405 and the allowed methods', async () => {
    const { res } = await call('https://aconn.me/abc', { method: 'POST' });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD');
  });
});
