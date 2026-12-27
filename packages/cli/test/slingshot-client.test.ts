import { mkdirSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { UsageError } from '../src/config.ts';
import type { Deps } from '../src/deps.ts';
import { HttpError, RateLimitedError } from '../src/http.ts';
import {
  ApiError,
  SlingshotClient,
  hasSlingshotAuth,
  slingshotFromEnv,
} from '../src/slingshot/client.ts';
import {
  credentialsPath,
  writeSession,
} from '../src/slingshot/credentials.ts';
import { staticToken } from '../src/slingshot/session.ts';
import { parseApiLink } from '../src/slingshot/types.ts';
import { testDeps } from './helpers/deps.ts';
import { brokenBodyReply, fakeFetch, jsonReply } from './helpers/fetch.ts';

const base = 'https://links.example.com';

// The admin API's Link carries more than ApiLink declares.
function apiLink(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '0b5c3d3e-5d2c-4b43-9d3e-1a2b3c4d5e6f',
    domain: 'aconn.me',
    slug: 'spfx',
    shortUrl: 'https://aconn.me/spfx',
    destination: 'https://example.com/spfx',
    title: null,
    status: 301,
    tags: ['a', 'b'],
    utm: { source: null, medium: null, campaign: null, term: null, content: null },
    startsAt: null,
    expiresAt: null,
    expiredDestination: null,
    og: { title: null, description: null, image: null, siteName: null },
    ogOverrides: { title: null, description: null, image: null, siteName: null },
    ogPassthrough: false,
    health: { status: null, httpStatus: null, checkedAt: null },
    source: 'created',
    shortioId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

function client(fetch: ReturnType<typeof fakeFetch>['fetch']) {
  const deps = testDeps({ fetch });
  return {
    deps,
    api: new SlingshotClient({ apiUrl: base, token: staticToken('slt_test'), deps }),
  };
}

describe('parseApiLink', () => {
  it('keeps the declared fields and ignores the rest', () => {
    const link = parseApiLink(apiLink({ tags: [] }));
    expect(link.slug).toBe('spfx');
    expect(link).not.toHaveProperty('shortUrl');
    expect(link).not.toHaveProperty('og');
  });

  it('keeps string values for the nullable fields', () => {
    const link = parseApiLink(
      apiLink({
        title: 'T',
        utm: { source: 's', medium: 'm', campaign: 'c', term: 't', content: 'x' },
        shortioId: 'sid',
      }),
    );
    expect(link.title).toBe('T');
    expect(link.utm.campaign).toBe('c');
    expect(link.shortioId).toBe('sid');
  });

  it.each([
    ['not an object', 'x'],
    ['an array', []],
    ['null', null],
    ['no slug', apiLink({ slug: undefined })],
    ['a numeric title', apiLink({ title: 3 })],
    ['a string status', apiLink({ status: '301' })],
    ['tags not an array', apiLink({ tags: 'a' })],
    ['a non-string tag', apiLink({ tags: [1] })],
    ['no utm', apiLink({ utm: undefined })],
    ['a bad utm field', apiLink({ utm: { source: 1 } })],
  ])('refuses %s', (_name, value) => {
    expect(() => parseApiLink(value)).toThrow(
      new Error('The API sent a link in an unexpected shape.'),
    );
  });
});

describe('SlingshotClient', () => {
  it('me() sends the bearer token', async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${base}/api/me`]: jsonReply(200, {
        accountId: 'acc-1',
        via: 'api_token',
      }),
    });
    expect(await client(fetch).api.me()).toEqual({
      accountId: 'acc-1',
      via: 'api_token',
    });
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer slt_test');
    expect(calls[0]?.headers.get('accept')).toBe('application/json');
    expect(calls[0]?.headers.get('content-type')).toBeNull();
  });

  it('me() refuses an answer of the wrong shape', async () => {
    const { fetch } = fakeFetch({
      [`GET ${base}/api/me`]: jsonReply(200, { accountId: 1 }),
    });
    await expect(client(fetch).api.me()).rejects.toThrow(
      'The API sent an answer in an unexpected shape.',
    );
  });

  it('listLinks follows nextCursor across pages', async () => {
    const first = `GET ${base}/api/links?domain=aconn.me&limit=200`;
    const second = `${first}&cursor=c%201`;
    const { fetch, calls } = fakeFetch({
      [first]: jsonReply(200, {
        links: [apiLink({ slug: 'a' }), apiLink({ slug: 'b' })],
        nextCursor: 'c 1',
      }),
      [second]: jsonReply(200, {
        links: [apiLink({ slug: 'c' })],
        nextCursor: null,
      }),
    });
    const slugs: string[] = [];
    for await (const link of client(fetch).api.listLinks('aconn.me')) {
      slugs.push(link.slug);
    }
    expect(slugs).toEqual(['a', 'b', 'c']);
    expect(calls).toHaveLength(2);
  });

  it.each([
    { links: 'x', nextCursor: null },
    { links: [], nextCursor: 3 },
    'x',
  ])('listLinks refuses the page %j', async (page) => {
    const { fetch } = fakeFetch({
      [`GET ${base}/api/links?domain=aconn.me&limit=200`]: jsonReply(200, page),
    });
    await expect(
      client(fetch).api.listLinks('aconn.me').next(),
    ).rejects.toThrow('The API sent an answer in an unexpected shape.');
  });

  it('getDomain returns the domain, or null on 404', async () => {
    const { fetch } = fakeFetch({
      [`GET ${base}/api/domains/aconn.me`]: jsonReply(200, {
        hostname: 'aconn.me',
        extra: 1,
      }),
      [`GET ${base}/api/domains/full.example`]: jsonReply(200, {
        hostname: 'full.example',
        rootDestination: 'https://www.example.com/',
        fallback: { kind: 'redirect', url: 'https://www.example.com/lost' },
      }),
      [`GET ${base}/api/domains/gone.example`]: jsonReply(404, {
        error: { code: 'not_found', message: 'x' },
      }),
      [`GET ${base}/api/domains/odd.example`]: jsonReply(200, { host: 1 }),
      [`GET ${base}/api/domains/denied.example`]: jsonReply(403, {}),
    });
    const { api } = client(fetch);
    expect(await api.getDomain('aconn.me')).toEqual({
      hostname: 'aconn.me',
      rootDestination: null,
      fallbackUrl: null,
    });
    expect(await api.getDomain('full.example')).toEqual({
      hostname: 'full.example',
      rootDestination: 'https://www.example.com/',
      fallbackUrl: 'https://www.example.com/lost',
    });
    expect(await api.getDomain('gone.example')).toBeNull();
    await expect(api.getDomain('odd.example')).rejects.toThrow(
      'The API sent an answer in an unexpected shape.',
    );
    await expect(api.getDomain('denied.example')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('createLink returns the parsed link and sends the JSON body', async () => {
    const { fetch, calls } = fakeFetch({
      [`POST ${base}/api/links`]: jsonReply(201, apiLink()),
    });
    const link = await client(fetch).api.createLink({ destination: 'x' });
    expect(link.slug).toBe('spfx');
    expect(calls[0]?.headers.get('content-type')).toBe('application/json');
    expect(calls[0]?.body).toBe('{"destination":"x"}');
  });

  it('createLink maps an error body to ApiError', async () => {
    const { fetch } = fakeFetch({
      [`POST ${base}/api/links`]: jsonReply(409, {
        error: { code: 'slug_taken', message: 'x' },
      }),
    });
    const error = await client(fetch)
      .api.createLink({})
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: 'slug_taken', message: 'x' });
  });

  it.each([
    ['text', new Response('nope', { status: 400 })],
    ['a non-object', jsonReply(400, 'x')],
    ['an error of the wrong shape', jsonReply(400, { error: { code: 1 } })],
    ['a missing error', jsonReply(400, {})],
  ])('falls back to a generic message for %s', async (_name, reply) => {
    const { fetch } = fakeFetch({ [`POST ${base}/api/links`]: reply });
    const error = await client(fetch)
      .api.createLink({})
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      status: 400,
      code: null,
      message: 'The API answered 400.',
    });
  });

  it('keeps the API error body of a 5xx that outlasted its retries', async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${base}/api/me`]: jsonReply(503, {
        error: { code: 'unavailable', message: 'try later' },
      }),
    });
    const error = await client(fetch).api.me().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 503,
      code: 'unavailable',
      message: 'try later',
    });
    expect(calls).toHaveLength(3);
  });

  it('keeps the API error body of a 5xx on createLink', async () => {
    const { fetch, calls } = fakeFetch({
      [`POST ${base}/api/links`]: jsonReply(500, {
        error: { code: 'internal', message: 'oops' },
      }),
    });
    const error = await client(fetch)
      .api.createLink({})
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 500, code: 'internal', message: 'oops' });
    expect(calls).toHaveLength(1);
  });

  it('retries a body read that times out', async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${base}/api/me`]: [
        brokenBodyReply(200, new DOMException('slow', 'TimeoutError')),
        jsonReply(200, { accountId: 'a', via: 'token' }),
      ],
    });
    expect(await client(fetch).api.me()).toEqual({ accountId: 'a', via: 'token' });
    expect(calls).toHaveLength(2);
  });

  it('reports a 2xx body that is not JSON as an HttpError', async () => {
    const { fetch } = fakeFetch({
      [`GET ${base}/api/me`]: new Response('<html>', { status: 200 }),
    });
    const error = await client(fetch).api.me().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect(error).not.toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 200,
      message: 'links.example.com sent a response that is not JSON',
    });
  });

  it('listLinks refuses a cursor the API already sent', async () => {
    const first = `GET ${base}/api/links?domain=aconn.me&limit=200`;
    const { fetch } = fakeFetch({
      [first]: jsonReply(200, { links: [], nextCursor: 'c1' }),
      [`${first}&cursor=c1`]: jsonReply(200, { links: [], nextCursor: 'c1' }),
    });
    await expect(
      client(fetch).api.listLinks('aconn.me').next(),
    ).rejects.toThrow('The API repeated a page cursor.');
  });

  it('createLink is never retried', async () => {
    const { fetch, calls } = fakeFetch({
      [`POST ${base}/api/links`]: jsonReply(503, {}),
    });
    const { api, deps } = client(fetch);
    const error = await api.createLink({}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 503 });
    expect(calls).toHaveLength(1);
    expect(deps.sleeps).toEqual([]);
  });

  it('updateLink retries a 503', async () => {
    const id = 'a/b';
    const { fetch, calls } = fakeFetch({
      [`PATCH ${base}/api/links/a%2Fb`]: [
        jsonReply(503, {}),
        jsonReply(200, apiLink()),
      ],
    });
    const link = await client(fetch).api.updateLink(id, { title: 't' });
    expect(link.id).toBe('0b5c3d3e-5d2c-4b43-9d3e-1a2b3c4d5e6f');
    expect(calls).toHaveLength(2);
  });

  it('putHistory sends the body to the history path', async () => {
    const answer = { linkId: 'l1', days: 3, clicks: 6, breakdowns: 4 };
    const { fetch, calls } = fakeFetch({
      [`PUT ${base}/api/links/l1/history`]: jsonReply(200, answer),
    });
    const body = { daily: [{ date: '2024-01-01', clicks: 2 }] };
    expect(await client(fetch).api.putHistory('l1', body)).toEqual(answer);
    expect(calls[0]?.body).toBe(JSON.stringify(body));
  });

  it('putHistory refuses an answer of the wrong shape', async () => {
    const { fetch } = fakeFetch({
      [`PUT ${base}/api/links/l1/history`]: jsonReply(200, { linkId: 'l1' }),
    });
    await expect(client(fetch).api.putHistory('l1', {})).rejects.toThrow(
      'The API sent an answer in an unexpected shape.',
    );
  });

  it('rejects a link missing slug', async () => {
    const { fetch } = fakeFetch({
      [`POST ${base}/api/links`]: jsonReply(201, apiLink({ slug: undefined })),
    });
    await expect(client(fetch).api.createLink({})).rejects.toThrow(
      'The API sent a link in an unexpected shape.',
    );
  });

  it('keeps a network failure as an HttpError with status 0', async () => {
    const deps = testDeps({ fetch: () => Promise.reject(new Error('down')) });
    const api = new SlingshotClient({ apiUrl: base, token: staticToken('t'), deps });
    const error = await api.me().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect(error).not.toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 0,
      message: 'could not reach links.example.com',
    });
  });

  it('keeps an exhausted 429 as a RateLimitedError', async () => {
    const { fetch } = fakeFetch({ [`GET ${base}/api/me`]: jsonReply(429, {}) });
    await expect(client(fetch).api.me()).rejects.toBeInstanceOf(
      RateLimitedError,
    );
  });
});

describe('slingshotFromEnv', () => {
  it('reads the token and the url', () => {
    const deps = testDeps({
      env: {
        SLINGSHOT_API_TOKEN: ' slt_x ',
        SLINGSHOT_API_URL: 'https://links.example.com/',
      },
    });
    expect(slingshotFromEnv(deps, undefined).apiUrl).toBe(base);
  });

  it('prefers the flag over the environment url', () => {
    const deps = testDeps({
      env: { SLINGSHOT_API_TOKEN: 't', SLINGSHOT_API_URL: 'https://e.test' },
    });
    expect(slingshotFromEnv(deps, base).apiUrl).toBe(base);
  });

  it('needs a sign-in', () => {
    expect(() => slingshotFromEnv(testDeps(), base)).toThrow(
      new UsageError(
        `Not signed in to ${base}. Run "slingshot login --api-url ${base}", or set SLINGSHOT_API_TOKEN.`,
      ),
    );
  });

  it.each([
    ['no token', {}],
    ['a token', { SLINGSHOT_API_TOKEN: 't' }],
  ])('needs a url with %s', (_name, env) => {
    expect(() => slingshotFromEnv(testDeps({ env }), undefined)).toThrow(
      new UsageError('Pass --api-url or set SLINGSHOT_API_URL.'),
    );
  });
});

const tokenRoute = `POST ${base}/oauth/token`;
const meRoute = `GET ${base}/api/me`;
const refused = () =>
  jsonReply(401, { error: { code: 'unauthorized', message: 'no' } });
const granted = () =>
  jsonReply(200, {
    access_token: 'access-2',
    refresh_token: 'refresh-2',
    expires_in: 3600,
  });

function signIn(deps: Deps): void {
  writeSession(deps, base, {
    clientId: 'client-1',
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    expiresAt: '2026-12-12T01:00:00.000Z',
  });
}

/** A client on the stored session, built as a command builds it. */
function signedIn(fetch: Deps['fetch']): SlingshotClient {
  const deps = testDeps({ fetch });
  signIn(deps);
  return slingshotFromEnv(deps, base);
}

const bearers = (calls: ReturnType<typeof fakeFetch>['calls']) =>
  calls.map((call) => call.headers.get('authorization'));

describe('SlingshotClient sign-in', () => {
  const account = { accountId: 'a', via: 'oauth' };

  it('uses the stored session', async () => {
    const { fetch, calls } = fakeFetch({ [meRoute]: jsonReply(200, account) });
    const api = signedIn(fetch);
    expect(api.auth).toBe('session');
    expect(await api.me()).toEqual(account);
    expect(bearers(calls)).toEqual(['Bearer access-1']);
  });

  it('lets the environment token win and does not retry it', async () => {
    const { fetch, calls } = fakeFetch({ [meRoute]: refused() });
    const deps = testDeps({ fetch, env: { SLINGSHOT_API_TOKEN: 'slt_env' } });
    signIn(deps);
    const api = slingshotFromEnv(deps, base);
    expect(api.auth).toBe('token');
    await expect(api.me()).rejects.toMatchObject({
      status: 401,
      message: 'no',
    });
    expect(bearers(calls)).toEqual(['Bearer slt_env']);
  });

  it('never reads the credentials file with the environment token', async () => {
    const { fetch } = fakeFetch({ [meRoute]: jsonReply(200, account) });
    const deps = testDeps({ fetch, env: { SLINGSHOT_API_TOKEN: 'slt_env' } });
    // reading a directory fails
    mkdirSync(credentialsPath(deps), { recursive: true });
    expect(hasSlingshotAuth(deps, undefined)).toBe(true);
    expect(await slingshotFromEnv(deps, base).me()).toEqual(account);
  });

  it.each([
    [
      'me()',
      meRoute,
      () => jsonReply(200, account),
      (api: SlingshotClient) => api.me(),
    ],
    [
      'createLink()',
      `POST ${base}/api/links`,
      () => jsonReply(201, apiLink()),
      (api: SlingshotClient) => api.createLink({ destination: 'x' }),
    ],
    [
      'exportCsv()',
      `GET ${base}/api/bulk/export`,
      () => new Response('a,b'),
      (api: SlingshotClient) => api.exportCsv({}),
    ],
  ])(
    'sends a refused request again once for %s',
    async (_name, route, ok, call) => {
      const { fetch, calls } = fakeFetch({
        [route]: [refused(), ok()],
        [tokenRoute]: granted(),
      });
      await expect(call(signedIn(fetch))).resolves.toBeDefined();
      expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
        route,
        tokenRoute,
        route,
      ]);
      expect(calls[0]?.headers.get('authorization')).toBe('Bearer access-1');
      expect(calls[2]?.headers.get('authorization')).toBe('Bearer access-2');
      expect(calls[2]?.body).toBe(calls[0]?.body);
    },
  );

  it('gives up after a second 401', async () => {
    const { fetch, calls } = fakeFetch({
      [meRoute]: refused(),
      [tokenRoute]: granted(),
    });
    await expect(signedIn(fetch).me()).rejects.toMatchObject({
      status: 401,
      message: 'no',
    });
    expect(calls.map((c) => c.url)).toEqual([
      `${base}/api/me`,
      `${base}/oauth/token`,
      `${base}/api/me`,
    ]);
  });

  it('releases the unread body of a refused export', async () => {
    const cancel = vi.fn();
    const { fetch } = fakeFetch({
      [`GET ${base}/api/bulk/export`]: [
        () => new Response(new ReadableStream({ cancel }), { status: 401 }),
        new Response('a'),
      ],
      [tokenRoute]: granted(),
    });
    expect(await signedIn(fetch).exportCsv({})).toBe('a');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('gives the second attempt a new timeout', async () => {
    const route = `${base}/api/bulk/p/apply`;
    const { fetch } = fakeFetch({
      [`POST ${route}`]: [
        refused(),
        jsonReply(200, { planId: 'p', applied: [], refused: [] }),
      ],
      [tokenRoute]: granted(),
    });
    const signals: unknown[] = [];
    const api = signedIn((input, init) => {
      if (input === route) signals.push(init?.signal);
      return fetch(input, init);
    });
    await api.confirmPlan('p', 'd');
    expect(signals).toHaveLength(2);
    expect(signals[1]).toBeInstanceOf(AbortSignal);
    expect(signals[1]).not.toBe(signals[0]);
  });
});

describe('hasSlingshotAuth', () => {
  it('is true with a stored session for the url', () => {
    const deps = testDeps({ env: { SLINGSHOT_API_URL: `${base}/` } });
    signIn(deps);
    expect(hasSlingshotAuth(deps, undefined)).toBe(true);
    expect(hasSlingshotAuth(deps, base)).toBe(true);
    expect(hasSlingshotAuth(deps, 'https://other.example.com')).toBe(false);
  });

  it('is false without a url or a token', () => {
    const deps = testDeps({ env: { SLINGSHOT_API_TOKEN: ' ' } });
    signIn(deps);
    expect(hasSlingshotAuth(deps, ' ')).toBe(false);
  });
});

describe('SlingshotClient CSV calls', () => {
  const planId = '0b5c3d3e-5d2c-4b43-9d3e-1a2b3c4d5e6f';
  const plan = {
    planId,
    digest: 'd',
    expiresAt: 'e',
    rows: 1,
    unchanged: 0,
    changes: [],
    creates: [],
    errors: [],
  };
  const make = (fetch: Deps['fetch']) =>
    new SlingshotClient({ apiUrl: base, token: staticToken('t'), deps: testDeps({ fetch }) });

  it('exports with no query when no filter is given', async () => {
    const { fetch } = fakeFetch({ [`GET ${base}/api/bulk/export`]: new Response('\uFEFFa') });
    expect(await make(fetch).exportCsv({})).toBe('\uFEFFa');
  });

  it('turns an export refusal into an ApiError', async () => {
    const { fetch } = fakeFetch({
      [`GET ${base}/api/bulk/export`]: jsonReply(400, { error: { code: 'bad', message: 'Bad.' } }),
    });
    await expect(make(fetch).exportCsv({})).rejects.toMatchObject({ status: 400, code: 'bad' });
  });

  it('dry-runs and confirms, narrowing the answers', async () => {
    const { fetch } = fakeFetch({
      [`POST ${base}/api/bulk/csv/dry-run`]: jsonReply(200, plan),
      [`POST ${base}/api/bulk/${planId}/apply`]: jsonReply(200, { planId, applied: [], refused: [] }),
    });
    const client = make(fetch);
    expect((await client.csvDryRun('x')).planId).toBe(planId);
    const withCreate = {
      ...plan,
      creates: [{ row: 2, shortUrl: null, fields: [{ field: 'domain', value: 'aconn.me' }] }],
    };
    const { fetch: createFetch } = fakeFetch({
      [`POST ${base}/api/bulk/csv/dry-run`]: jsonReply(200, withCreate),
    });
    expect((await make(createFetch).csvDryRun('x')).creates).toEqual([
      { row: 2, shortUrl: null, domain: 'aconn.me', fields: [{ field: 'domain', value: 'aconn.me' }] },
    ]);
    expect(await client.confirmPlan(planId, 'd')).toEqual({ planId, applied: [], refused: [] });
  });

  it.each([
    [[]],
    [{ ...plan, rows: 'x' }],
    [{ ...plan, changes: [1] }],
    [{ ...plan, changes: 'x' }],
    [{ ...plan, planId: 1 }],
    // a new link always has a domain field
    [{ ...plan, creates: [{ row: 2, shortUrl: null, fields: [{ field: 'destination', value: 'https://x.test/' }] }] }],
  ])('rejects a malformed plan %#', async (answer) => {
    const { fetch } = fakeFetch({ [`POST ${base}/api/bulk/csv/dry-run`]: jsonReply(200, answer) });
    await expect(make(fetch).csvDryRun('x')).rejects.toThrow('unexpected shape');
  });

  it.each([[[]], [{ planId, applied: 'x', refused: [] }], [{ planId, applied: [{ shortUrl: 1 }], refused: [] }]])(
    'rejects a malformed result %#',
    async (answer) => {
      const { fetch } = fakeFetch({ [`POST ${base}/api/bulk/${planId}/apply`]: jsonReply(200, answer) });
      await expect(make(fetch).confirmPlan(planId, 'd')).rejects.toThrow('unexpected shape');
    },
  );
});
