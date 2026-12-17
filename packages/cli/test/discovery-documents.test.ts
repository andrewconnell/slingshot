import { aiCatalog } from '@andrewconnell/slingshot-core/discovery';
import { describe, expect, it } from 'vitest';
import { adminHostnameOf, checkDocuments } from '../src/discovery/documents.ts';
import { VERIFY_USER_AGENT } from '../src/probe.ts';
import { testDeps } from './helpers/deps.ts';
import { brokenBodyReply, fakeFetch, jsonReply, type Reply } from './helpers/fetch.ts';

// fakeFetch clones a plain reply, and a clone's body cannot be
// cancelled alone, so a reply the code may discard is built per request
const json = (body: unknown, status = 200): Reply => () => jsonReply(status, body);
const plain = (status: number, headers: Record<string, string> = {}): Reply => () =>
  new Response('', { status, headers });

const CAT = aiCatalog('links.example.com');
const SHORT = 'GET https://aconn.me/.well-known/ai-catalog.json';
const ADMIN = 'GET https://links.example.com/.well-known/ai-catalog.json';
const CARD = 'GET https://links.example.com/.well-known/mcp/server-card.json';
const OPENAPI = 'GET https://links.example.com/openapi.json';

function routes(over: Record<string, Reply | Reply[]> = {}) {
  return {
    [SHORT]: json(CAT),
    [ADMIN]: json(CAT),
    [CARD]: json({}),
    [OPENAPI]: json({}),
    ...over,
  };
}

async function run(over: Record<string, Reply | Reply[]> = {}, admin = 'links.example.com') {
  const { fetch, calls } = fakeFetch(routes(over));
  const checks = await checkDocuments(testDeps({ fetch }), 'aconn.me', admin);
  return { checks, calls };
}

describe('checkDocuments', () => {
  it('checks the catalogs, the card and every listed URL once', async () => {
    const { checks, calls } = await run();
    expect(checks.map((c) => c.url.replace('https://', ''))).toEqual([
      'aconn.me/.well-known/ai-catalog.json',
      'links.example.com/.well-known/ai-catalog.json',
      'links.example.com/.well-known/mcp/server-card.json',
      'links.example.com/openapi.json',
    ]);
    expect(checks.every((c) => c.ok && c.detail === '200')).toBe(true);
    for (const call of calls) {
      expect(call.headers.get('user-agent')).toBe(VERIFY_USER_AGENT);
    }
  });

  it('checks the admin catalog once when the domain is the admin host', async () => {
    const { fetch } = fakeFetch(routes({ 'GET https://links.example.com/.well-known/ai-catalog.json': json(CAT) }));
    const checks = await checkDocuments(testDeps({ fetch }), 'links.example.com', 'links.example.com');
    expect(checks).toHaveLength(3);
  });

  it('still checks the admin catalog when the shortlink one is 404', async () => {
    const { checks } = await run({ [SHORT]: plain(404) });
    expect(checks[0]).toEqual({
      url: 'https://aconn.me/.well-known/ai-catalog.json',
      ok: false,
      detail: 'answered 404',
    });
    expect(checks).toHaveLength(4);
    expect(checks.slice(1).every((c) => c.ok)).toBe(true);
  });

  it('does not follow a redirect', async () => {
    const { checks } = await run({
      [SHORT]: plain(301, { location: 'https://x.example/' }),
    });
    expect(checks[0]?.detail).toBe('answered 301');
  });

  it('reports a card that answers 404', async () => {
    const { checks } = await run({ [CARD]: plain(404) });
    expect(checks.find((c) => c.url.endsWith('server-card.json'))).toMatchObject({
      ok: false,
      detail: 'answered 404',
    });
  });

  it('reports a body that is not JSON, and follows none of its entries', async () => {
    const { checks } = await run({
      [SHORT]: () => new Response('not json'),
      [ADMIN]: () => new Response('not json'),
    });
    expect(checks.map((c) => c.detail)).toEqual(['not JSON', 'not JSON', '200']);
  });

  it('reports a catalog body that fails while it is read', async () => {
    const { checks } = await run({
      [SHORT]: brokenBodyReply(200, new DOMException('slow', 'TimeoutError')),
      [ADMIN]: brokenBodyReply(200, new TypeError('terminated')),
    });
    expect(checks.map((c) => c.detail)).toEqual(['timed out', 'request failed', '200']);
  });

  it.each([{ entries: [] }, { entries: 'x' }, [], 'x'])(
    'reports a catalog with no entries: %j',
    async (body) => {
      const { checks } = await run({ [SHORT]: json(body) });
      expect(checks[0]).toMatchObject({ ok: false, detail: 'lists no entries' });
    },
  );

  it('reports an entry that is not on the admin host', async () => {
    const other = aiCatalog('other.example');
    const { checks } = await run({ [SHORT]: json(other) });
    expect(checks[0]).toMatchObject({
      ok: false,
      detail: 'entry https://other.example/.well-known/mcp/server-card.json is not on links.example.com',
    });
    // the off-host URLs are never requested
    expect(checks.map((c) => c.url)).not.toContain('https://other.example/openapi.json');
  });

  it('strips control characters from an entry URL it reports', async () => {
    const off = { ...CAT, entries: [{ url: 'https://other.example/\u001b[2J\u009bx\u007f' }] };
    const on = { ...CAT, entries: [{ url: 'https://links.example.com/a\u0085b\u001f' }] };
    const { checks } = await run({
      [SHORT]: json(off),
      [ADMIN]: json(on),
      'GET https://links.example.com/a\u0085b\u001f': json({}),
    });
    expect(checks[0]?.detail).toBe('entry https://other.example/[2Jx is not on links.example.com');
    expect(checks.map((c) => c.url)).toContain('https://links.example.com/ab');
  });

  it('skips an entry without a string url', async () => {
    const odd = { ...CAT, entries: [...CAT.entries, { identifier: 'urn:air:x:y:z', data: {} }, 'junk'] };
    const { checks } = await run({ [SHORT]: json(odd) });
    expect(checks).toHaveLength(4);
    expect(checks.every((c) => c.ok)).toBe(true);
  });

  it('reports a timeout and a failed request', async () => {
    const { checks } = await run({
      [SHORT]: () => {
        throw new DOMException('slow', 'TimeoutError');
      },
      [CARD]: () => {
        throw new TypeError('boom');
      },
    });
    expect(checks[0]?.detail).toBe('timed out');
    expect(checks.find((c) => c.url.endsWith('server-card.json'))?.detail).toBe('request failed');
  });
});

describe('adminHostnameOf', () => {
  it.each([
    null,
    'http://localhost:8787',
    'https://localhost',
    'https://127.0.0.1',
    'https://links.example.com:8443',
    'https://links.example.com/x',
  ])('is null for %s', (origin) => {
    expect(adminHostnameOf(origin)).toBeNull();
  });

  it('returns the hostname of an https origin', () => {
    expect(adminHostnameOf('https://links.example.com')).toBe('links.example.com');
  });
});
