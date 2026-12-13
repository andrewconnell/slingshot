import { describe, expect, it } from 'vitest';
import { UsageError } from '../src/config.ts';
import { HttpError, RateLimitedError } from '../src/http.ts';
import {
  SHORTIO_API_ORIGIN,
  SHORTIO_STATS_ORIGIN,
  ShortioClient,
  shortioFromEnv,
} from '../src/shortio/client.ts';
import { testDeps } from './helpers/deps.ts';
import { brokenBodyReply, fakeFetch, jsonReply } from './helpers/fetch.ts';
import { shortioDomain, shortioLink } from './fixtures/shortio.ts';

const KEY = 'k_secret';

function client(
  fetch: ReturnType<typeof fakeFetch>['fetch'],
  statsIntervalMs?: number,
) {
  const deps = testDeps({ fetch });
  return {
    deps,
    api: new ShortioClient({ apiKey: KEY, deps, statsIntervalMs }),
  };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return await promise.catch((e: unknown) => e);
}

describe('ShortioClient', () => {
  it('names the two origins', () => {
    expect(SHORTIO_API_ORIGIN).toBe('https://api.short.io');
    expect(SHORTIO_STATS_ORIGIN).toBe('https://statistics.short.io');
  });

  it('listDomains pages by offset until a short page', async () => {
    const first = Array.from({ length: 300 }, (_, i) =>
      shortioDomain({ id: i + 1, hostname: `d${i + 1}.example.com` }),
    );
    const { fetch, calls } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=0`]: jsonReply(
        200,
        first,
      ),
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=300`]: jsonReply(
        200,
        [shortioDomain({ id: 301 }), { junk: true }],
      ),
    });
    const out = await client(fetch).api.listDomains();
    expect(out.raw).toHaveLength(302);
    expect(out.domains).toHaveLength(301);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.headers.get('authorization')).toBe(KEY);
    expect(calls[0]?.headers.get('accept')).toBe('application/json');
  });

  it('listDomains counts the domains it could not parse', async () => {
    const { fetch } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=0`]: jsonReply(
        200,
        [shortioDomain(), { junk: true }, shortioDomain({ id: -1 })],
      ),
    });
    const out = await client(fetch).api.listDomains();
    expect(out.domains).toHaveLength(1);
    expect(out.unparsed).toBe(2);
  });

  it('listDomains stops when a page repeats the previous ids', async () => {
    const page = Array.from({ length: 300 }, (_, i) =>
      shortioDomain({ id: i + 1, hostname: `d${i + 1}.example.com` }),
    );
    const { fetch, calls } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=0`]: jsonReply(
        200,
        page,
      ),
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=300`]: jsonReply(
        200,
        page,
      ),
    });
    expect(await failure(client(fetch).api.listDomains())).toMatchObject({
      message: 'short.io repeated a page of domains.',
    });
    expect(calls).toHaveLength(2);
  });

  const domainPage = (from: number) =>
    Array.from({ length: 300 }, (_, i) =>
      shortioDomain({ id: from + i, hostname: `d${from + i}.example.com` }),
    );

  it('listDomains stops on an A, B, A cycle of pages', async () => {
    const route = (offset: number, page: unknown[]) =>
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=${offset}`, jsonReply(200, page)] as const;
    const { fetch, calls } = fakeFetch(
      Object.fromEntries([
        route(0, domainPage(1)),
        route(300, domainPage(301)),
        route(600, domainPage(1)),
      ]),
    );
    expect(await failure(client(fetch).api.listDomains())).toMatchObject({
      message: 'short.io repeated a page of domains.',
    });
    expect(calls).toHaveLength(3);
  });

  it('listDomains stops when a short last page repeats one id', async () => {
    const { fetch } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=0`]: jsonReply(
        200,
        domainPage(1),
      ),
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=300`]: jsonReply(
        200,
        [shortioDomain({ id: 300 })],
      ),
    });
    expect(await failure(client(fetch).api.listDomains())).toMatchObject({
      message: 'short.io repeated a page of domains.',
    });
  });

  it('listDomains refuses a full page without any ids', async () => {
    const { fetch } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=0`]: jsonReply(
        200,
        Array.from({ length: 300 }, () => ({ junk: true })),
      ),
    });
    expect(await failure(client(fetch).api.listDomains())).toMatchObject({
      message: 'short.io sent a full page of domains without ids.',
    });
  });

  it('listDomains refuses an answer that is not an array', async () => {
    const { fetch } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=0`]: jsonReply(
        200,
        {},
      ),
    });
    expect(await failure(client(fetch).api.listDomains())).toMatchObject({
      message: 'short.io sent an answer in an unexpected shape.',
    });
  });

  it('listLinks follows pageToken and counts unparseable items', async () => {
    const first = `GET ${SHORTIO_API_ORIGIN}/api/links?domain_id=101&limit=150`;
    const items1 = [shortioLink(), { junk: true }];
    const items2 = [shortioLink({ idString: 'lnk_2', path: 'b' })];
    const { fetch, calls } = fakeFetch({
      [first]: jsonReply(200, { count: 3, links: items1, nextPageToken: 'p2' }),
      [`${first}&pageToken=p2`]: jsonReply(200, {
        count: 3,
        links: items2,
        nextPageToken: null,
      }),
    });
    const out = await client(fetch).api.listLinks(101);
    expect(out.raw).toEqual([...items1, ...items2]);
    expect(out.links.map((l) => l.idString)).toEqual(['lnk_1', 'lnk_2']);
    expect(out.unparsed).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.headers.get('authorization')).toBe(KEY);
  });

  it('listLinks refuses a page without a nextPageToken key', async () => {
    const { fetch } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/links?domain_id=7&limit=150`]: jsonReply(
        200,
        { links: [shortioLink()] },
      ),
    });
    const error = await failure(client(fetch).api.listLinks(7));
    expect(error).not.toBeInstanceOf(HttpError);
    expect(error).toMatchObject({
      message: 'short.io sent a link page without nextPageToken.',
    });
  });

  it('listLinks ends only on an explicit null token', async () => {
    const { fetch } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/links?domain_id=7&limit=150`]: jsonReply(
        200,
        { links: [], nextPageToken: null },
      ),
    });
    expect((await client(fetch).api.listLinks(7)).raw).toEqual([]);
  });

  it('listLinks stops on a repeated page token', async () => {
    const first = `GET ${SHORTIO_API_ORIGIN}/api/links?domain_id=101&limit=150`;
    const { fetch } = fakeFetch({
      [first]: jsonReply(200, { links: [], nextPageToken: 'p2' }),
      [`${first}&pageToken=p2`]: jsonReply(200, {
        links: [],
        nextPageToken: 'p2',
      }),
    });
    expect(await failure(client(fetch).api.listLinks(101))).toMatchObject({
      message: 'short.io repeated a page token for domain 101.',
    });
  });

  it.each([
    ['not an object', []],
    ['links not an array', { links: 'x' }],
    ['a numeric token', { links: [], nextPageToken: 5 }],
  ])('listLinks refuses a page that is %s', async (_name, page) => {
    const { fetch } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/links?domain_id=101&limit=150`]:
        jsonReply(200, page),
    });
    expect(await failure(client(fetch).api.listLinks(101))).toMatchObject({
      message: 'short.io sent an answer in an unexpected shape.',
    });
  });

  it('targeting reads countries and regions', async () => {
    const countries = [{ country: 'US', url: 'https://x.test/' }];
    const regions = [{ region: 'CA' }];
    const { fetch, calls } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/link_country/lnk%2F1`]: jsonReply(200, countries),
      [`GET ${SHORTIO_API_ORIGIN}/link_region/lnk%2F1`]: jsonReply(200, regions),
    });
    expect(await client(fetch).api.targeting('lnk/1')).toEqual({
      countries,
      regions,
    });
    expect(calls[1]?.headers.get('authorization')).toBe(KEY);
  });

  it('targeting refuses an answer that is not an array', async () => {
    const { fetch } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/link_country/lnk_1`]: jsonReply(200, []),
      [`GET ${SHORTIO_API_ORIGIN}/link_region/lnk_1`]: jsonReply(200, {}),
    });
    expect(await failure(client(fetch).api.targeting('lnk_1'))).toMatchObject({
      message: 'short.io sent an answer in an unexpected shape.',
    });
  });

  const statsUrl = `${SHORTIO_STATS_ORIGIN}/statistics/link/lnk_1?period=total&tz=UTC&clicksChartInterval=day`;

  it('linkStats requests the total period by day', async () => {
    const stats = { totalClicks: 7 };
    const { fetch, calls } = fakeFetch({
      [`GET ${statsUrl}`]: jsonReply(200, stats),
    });
    expect(await client(fetch).api.linkStats('lnk_1')).toEqual(stats);
    expect(calls[0]?.headers.get('authorization')).toBe(KEY);
  });

  it('paces statistics requests 1100 ms apart', async () => {
    const { fetch } = fakeFetch({ [`GET ${statsUrl}`]: jsonReply(200, {}) });
    const { api, deps } = client(fetch);
    await api.linkStats('lnk_1');
    await api.linkStats('lnk_1');
    expect(deps.sleeps).toEqual([1100]);
  });

  it('takes the statistics interval from the options', async () => {
    const { fetch } = fakeFetch({ [`GET ${statsUrl}`]: jsonReply(200, {}) });
    const { api, deps } = client(fetch, 50);
    await api.linkStats('lnk_1');
    await api.linkStats('lnk_1');
    expect(deps.sleeps).toEqual([50]);
  });

  it('does not pace the list endpoints', async () => {
    const { fetch } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=0`]: jsonReply(
        200,
        [],
      ),
    });
    const { api, deps } = client(fetch);
    await api.listDomains();
    await api.listDomains();
    expect(deps.sleeps).toEqual([]);
  });

  it('retries a 403 on statistics', async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${statsUrl}`]: [jsonReply(403, {}), jsonReply(200, { ok: 1 })],
    });
    expect(await client(fetch).api.linkStats('lnk_1')).toEqual({ ok: 1 });
    expect(calls).toHaveLength(2);
  });

  it('retries a statistics body that fails on the network', async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${statsUrl}`]: [
        brokenBodyReply(200, new DOMException('slow', 'TimeoutError')),
        jsonReply(200, { ok: 1 }),
      ],
    });
    expect(await client(fetch).api.linkStats('lnk_1')).toEqual({ ok: 1 });
    expect(calls).toHaveLength(2);
  });

  it('answers a list 403 at once', async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/links?domain_id=101&limit=150`]:
        jsonReply(403, {}),
    });
    const error = await failure(client(fetch).api.listLinks(101));
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({
      status: 403,
      message: 'short.io answered 403 for links of domain 101',
    });
    expect(calls).toHaveLength(1);
  });

  it.each([
    [
      'the domain list',
      `${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=0`,
      (api: ShortioClient) => api.listDomains(),
    ],
    [
      'targeting of lnk_1',
      `${SHORTIO_API_ORIGIN}/link_country/lnk_1`,
      (api: ShortioClient) => api.targeting('lnk_1'),
    ],
    [
      'statistics of lnk_1',
      statsUrl,
      (api: ShortioClient) => api.linkStats('lnk_1'),
    ],
  ])('names %s in a 404', async (what, url, call) => {
    const { fetch } = fakeFetch({ [`GET ${url}`]: jsonReply(404, {}) });
    expect(await failure(call(client(fetch).api))).toMatchObject({
      status: 404,
      message: `short.io answered 404 for ${what}`,
    });
  });

  it('names the request in a 5xx that outlasted its retries', async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/link_country/lnk_1`]: jsonReply(503, {}),
    });
    const error = await failure(client(fetch).api.targeting('lnk_1'));
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({
      status: 503,
      message: 'short.io answered 503 for targeting of lnk_1',
    });
    expect(calls).toHaveLength(6);
  });

  it('keeps a network failure and a 2xx non-JSON body as they are', async () => {
    const down = client(() => Promise.reject(new Error(`down ${KEY}`)));
    expect(await failure(down.api.listDomains())).toMatchObject({
      status: 0,
      message: 'could not reach api.short.io',
    });
    const { fetch } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=0`]:
        new Response('<html>', { status: 200 }),
    });
    expect(await failure(client(fetch).api.listDomains())).toMatchObject({
      status: 200,
      message: 'api.short.io sent a response that is not JSON',
    });
  });

  it('keeps an exhausted 429 as a RateLimitedError', async () => {
    const { fetch } = fakeFetch({
      [`GET ${statsUrl}`]: jsonReply(429, {}),
    });
    const error = await failure(client(fetch).api.linkStats('lnk_1'));
    expect(error).toBeInstanceOf(RateLimitedError);
  });

  it('never puts the key in an error message', async () => {
    const links = `${SHORTIO_API_ORIGIN}/api/links?domain_id=101&limit=150`;
    const { fetch } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=0`]: jsonReply(
        404,
        {},
      ),
      [`GET ${links}`]: jsonReply(200, { links: [] }),
      [`GET ${SHORTIO_API_ORIGIN}/link_country/lnk_1`]: jsonReply(503, {}),
    });
    const { api } = client(fetch);
    const down = client(() => Promise.reject(new Error(`down ${KEY}`)));
    const errors = [
      await failure(api.listDomains()),
      await failure(api.listLinks(101)),
      await failure(api.targeting('lnk_1')),
      await failure(down.api.listDomains()),
    ];
    expect(errors).toHaveLength(4);
    for (const error of errors) {
      expect((error as Error).message).not.toContain(KEY);
    }
  });
});

describe('shortioFromEnv', () => {
  it('reads SHORT_IO_API_KEY', async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=0`]: jsonReply(
        200,
        [],
      ),
    });
    const deps = testDeps({ fetch, env: { SHORT_IO_API_KEY: ` ${KEY} ` } });
    await shortioFromEnv(deps).listDomains();
    expect(calls[0]?.headers.get('authorization')).toBe(KEY);
  });

  it('needs the key', () => {
    expect(() => shortioFromEnv(testDeps())).toThrow(UsageError);
    expect(() => shortioFromEnv(testDeps())).toThrow('SHORT_IO_API_KEY');
  });

  it('passes the statistics interval on', async () => {
    const url = `${SHORTIO_STATS_ORIGIN}/statistics/link/a?period=total&tz=UTC&clicksChartInterval=day`;
    const { fetch } = fakeFetch({ [`GET ${url}`]: jsonReply(200, {}) });
    const deps = testDeps({ fetch, env: { SHORT_IO_API_KEY: KEY } });
    const api = shortioFromEnv(deps, 7);
    await api.linkStats('a');
    await api.linkStats('a');
    expect(deps.sleeps).toEqual([7]);
  });
});
