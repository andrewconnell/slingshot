import { describe, expect, it } from 'vitest';
import {
  HttpError,
  Pacer,
  REQUEST_TIMEOUT_MS,
  RateLimitedError,
  fetchJson,
  readJson,
  retryDelayMs,
  sendWithRetry,
} from '../src/http.ts';
import { testDeps } from './helpers/deps.ts';
import { brokenBodyReply, fakeFetch, jsonReply } from './helpers/fetch.ts';

const now = new Date('2026-12-12T00:00:00.000Z');
const url = 'https://api.short.io/api/domains?limit=300&key=hidden';
const key = `GET ${url}`;
const policy = { maxAttempts: 3, retryOn403: false };

describe('retryDelayMs', () => {
  it.each([
    [429, 1, '7', 7000],
    [429, 1, '0', 1000],
    [429, 1, '900', 600000],
    [429, 1, 'Sat, 12 Dec 2026 00:00:10 GMT', 10000],
    [429, 1, 'Sat, 11 Dec 2026 00:00:10 GMT', 1000],
    [429, 1, 'soon', 30000],
    [429, 2, null, 60000],
    [403, 6, null, 600000],
    ['server', 1, null, 2000],
    ['server', 7, null, 60000],
  ] as const)('%s attempt %s retry-after %s -> %s', (kind, n, after, ms) => {
    expect(retryDelayMs(kind, n, after, now)).toBe(ms);
  });
});

describe('Pacer', () => {
  it('sleeps the rest of the interval after the first call', async () => {
    let t = now.getTime();
    const deps = testDeps({ now: () => new Date(t) });
    const pacer = new Pacer(1100, deps);
    for (let i = 0; i < 3; i += 1) {
      await pacer.wait();
      t += 300;
    }
    expect(deps.sleeps).toEqual([800, 800]);
  });

  it('does not sleep once the interval has passed', async () => {
    let t = now.getTime();
    const deps = testDeps({ now: () => new Date(t) });
    const pacer = new Pacer(1000, deps);
    await pacer.wait();
    t += 5000;
    await pacer.wait();
    expect(deps.sleeps).toEqual([]);
  });
});

describe('sendWithRetry', () => {
  it('waits out retry-after then returns the 200', async () => {
    const { fetch, calls } = fakeFetch({
      [key]: [
        jsonReply(429, {}, { 'retry-after': '2' }),
        jsonReply(200, { ok: true }),
      ],
    });
    const deps = testDeps({ fetch });
    const res = await sendWithRetry(deps, url, {}, policy);
    expect(res.status).toBe(200);
    expect(deps.sleeps).toEqual([2000]);
    expect(calls).toHaveLength(2);
  });

  it('throws RateLimitedError after six 429s', async () => {
    const { fetch } = fakeFetch({ [key]: jsonReply(429, {}) });
    const deps = testDeps({ fetch });
    const error = await sendWithRetry(deps, url, {}, {
      maxAttempts: 6,
      retryOn403: false,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect(error).toMatchObject({
      host: 'api.short.io',
      status: 429,
      attempts: 6,
      message:
        'api.short.io kept answering 429 after 6 attempts. Wait, then run the same command again to resume.',
    });
    expect(deps.sleeps).toHaveLength(5);
  });

  it('returns a 403 at once without retryOn403', async () => {
    const { fetch, calls } = fakeFetch({ [key]: jsonReply(403, {}) });
    const res = await sendWithRetry(testDeps({ fetch }), url, {}, policy);
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(1);
  });

  it('retries a 403 with retryOn403', async () => {
    const { fetch, calls } = fakeFetch({
      [key]: [jsonReply(403, {}), jsonReply(403, {}), jsonReply(200, {})],
    });
    const deps = testDeps({ fetch });
    const res = await sendWithRetry(deps, url, {}, {
      maxAttempts: 3,
      retryOn403: true,
    });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(3);
    expect(deps.sleeps).toEqual([30000, 60000]);
  });

  it('throws RateLimitedError for an exhausted 403', async () => {
    const { fetch } = fakeFetch({ [key]: jsonReply(403, {}) });
    const error = await sendWithRetry(testDeps({ fetch }), url, {}, {
      maxAttempts: 2,
      retryOn403: true,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 403, attempts: 2 });
  });

  it('retries a 503 with the server backoff', async () => {
    const { fetch } = fakeFetch({
      [key]: [jsonReply(503, {}), jsonReply(200, {})],
    });
    const deps = testDeps({ fetch });
    const res = await sendWithRetry(deps, url, {}, policy);
    expect(res.status).toBe(200);
    expect(deps.sleeps).toEqual([2000]);
  });

  it('throws HttpError naming only the host for an exhausted 503', async () => {
    const { fetch } = fakeFetch({ [key]: jsonReply(503, {}) });
    const error = await sendWithRetry(testDeps({ fetch }), url, {}, policy).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({
      status: 503,
      message: 'api.short.io answered 503',
    });
  });

  it('ignores a body that cannot be cancelled', async () => {
    const stuck = (): Response =>
      new Response(
        new ReadableStream({
          cancel() {
            throw new Error('stuck');
          },
        }),
        { status: 503 },
      );
    const { fetch } = fakeFetch({ [key]: [stuck, jsonReply(200, {})] });
    const res = await sendWithRetry(testDeps({ fetch }), url, {}, policy);
    expect(res.status).toBe(200);
  });

  it('does not retry a 404', async () => {
    const { fetch, calls } = fakeFetch({ [key]: jsonReply(404, {}) });
    const res = await sendWithRetry(testDeps({ fetch }), url, {}, policy);
    expect(res.status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it('reports a network failure with status 0 and no query', async () => {
    let calls = 0;
    const deps = testDeps({
      fetch: () => {
        calls += 1;
        return Promise.reject(new Error('boom key=hidden'));
      },
    });
    const error = await sendWithRetry(deps, url, {}, policy).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({
      status: 0,
      message: 'could not reach api.short.io',
    });
    expect(calls).toBe(3);
  });

  it('retries a timeout like a network error', async () => {
    let calls = 0;
    const deps = testDeps({
      fetch: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new DOMException('timed out', 'TimeoutError'))
          : Promise.resolve(jsonReply(200, {}));
      },
    });
    const res = await sendWithRetry(deps, url, {}, policy);
    expect(res.status).toBe(200);
    expect(deps.sleeps).toEqual([2000]);
  });

  it('adds a timeout signal when the caller gave none', async () => {
    expect(REQUEST_TIMEOUT_MS).toBe(30000);
    const seen: (AbortSignal | null | undefined)[] = [];
    const deps = testDeps({
      fetch: (_input, init) => {
        seen.push(init?.signal);
        return Promise.resolve(jsonReply(200, {}));
      },
    });
    await sendWithRetry(deps, url, { method: 'GET' }, policy);
    expect(seen[0]).toBeInstanceOf(AbortSignal);
  });

  it('keeps the signal the caller gave', async () => {
    const own = new AbortController().signal;
    const seen: (AbortSignal | null | undefined)[] = [];
    const deps = testDeps({
      fetch: (_input, init) => {
        seen.push(init?.signal);
        return Promise.resolve(jsonReply(200, {}));
      },
    });
    await sendWithRetry(deps, url, { signal: own }, policy);
    expect(seen[0]).toBe(own);
  });

  it('paces before every attempt', async () => {
    const { fetch } = fakeFetch({
      [key]: [jsonReply(503, {}), jsonReply(200, {})],
    });
    const deps = testDeps({ fetch });
    const waits: number[] = [];
    const pacer = {
      wait: () => {
        waits.push(waits.length);
        return Promise.resolve();
      },
    } as unknown as Pacer;
    await sendWithRetry(deps, url, {}, policy, pacer);
    expect(waits).toHaveLength(2);
  });
});

describe('readJson', () => {
  it('parses a JSON body', async () => {
    expect(await readJson(jsonReply(200, { a: 1 }))).toEqual({ a: 1 });
  });

  it('wraps invalid JSON in an HttpError that names the host', async () => {
    const res = new Response('<html>', { status: 200 });
    Object.defineProperty(res, 'url', { value: url });
    const error = await readJson(res).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({
      status: 200,
      message: 'api.short.io sent a response that is not JSON',
    });
  });

  it('falls back to a generic host when the response has no url', async () => {
    const error = await readJson(new Response('x')).catch((e: unknown) => e);
    expect(error).toMatchObject({
      message: 'the server sent a response that is not JSON',
    });
  });
});

describe('sendWithRetry error handling', () => {
  it('lets a programming error outside fetch propagate at once', async () => {
    let calls = 0;
    const deps = testDeps({
      fetch: () => {
        calls += 1;
        return Promise.resolve({
          status: 503,
          headers: {
            get() {
              throw new Error('bug in the layer');
            },
          },
        } as unknown as Response);
      },
    });
    await expect(sendWithRetry(deps, url, {}, policy)).rejects.toThrow(
      'bug in the layer',
    );
    expect(calls).toBe(1);
  });

  it('keeps the last network error as the cause', async () => {
    const errors = [new Error('first'), new Error('second'), new Error('last')];
    let calls = 0;
    const deps = testDeps({
      fetch: () => Promise.reject(errors[calls++] as Error),
    });
    const error = await sendWithRetry(deps, url, {}, policy).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({
      status: 0,
      message: 'could not reach api.short.io',
    });
    expect((error as HttpError).cause).toBe(errors[2]);
  });

  it.each([
    [1, 'after 1 attempt. Wait'],
    [2, 'after 2 attempts. Wait'],
  ])('words %s attempt(s) correctly', async (maxAttempts, text) => {
    const { fetch } = fakeFetch({ [key]: jsonReply(429, {}) });
    const error = await sendWithRetry(testDeps({ fetch }), url, {}, {
      maxAttempts,
      retryOn403: false,
    }).catch((e: unknown) => e);
    expect((error as Error).message).toContain(text);
  });
});

describe('fetchJson', () => {
  const body = { ok: true };

  it('returns the response and the parsed body', async () => {
    const { fetch } = fakeFetch({ [key]: jsonReply(200, body) });
    const out = await fetchJson(testDeps({ fetch }), url, {}, policy);
    expect(out.res.status).toBe(200);
    expect(out.body).toEqual(body);
  });

  it.each([
    ['a TypeError', new TypeError('terminated')],
    ['a TimeoutError', new DOMException('slow', 'TimeoutError')],
    ['an AbortError', new DOMException('stop', 'AbortError')],
  ])('retries a body read that fails with %s', async (_name, failure) => {
    const { fetch, calls } = fakeFetch({
      [key]: [brokenBodyReply(200, failure), jsonReply(200, body)],
    });
    const deps = testDeps({ fetch });
    const out = await fetchJson(deps, url, {}, policy);
    expect(out.body).toEqual(body);
    expect(calls).toHaveLength(2);
    expect(deps.sleeps).toEqual([2000]);
  });

  it('counts body-read failures against the same attempts', async () => {
    const failure = new TypeError('terminated');
    const { fetch, calls } = fakeFetch({
      [key]: [
        jsonReply(503, {}),
        brokenBodyReply(200, failure),
        brokenBodyReply(200, failure),
      ],
    });
    const error = await fetchJson(testDeps({ fetch }), url, {}, policy).catch(
      (e: unknown) => e,
    );
    expect(calls).toHaveLength(3);
    expect(error).toMatchObject({
      status: 0,
      message: 'could not reach api.short.io',
    });
    expect((error as HttpError).cause).toBe(failure);
  });

  it('does not call a failed body read "not JSON"', async () => {
    const { fetch } = fakeFetch({
      [key]: brokenBodyReply(200, new TypeError('terminated')),
    });
    const error = await fetchJson(testDeps({ fetch }), url, {}, policy).catch(
      (e: unknown) => e,
    );
    expect((error as Error).message).not.toContain('not JSON');
  });

  it('reports a body that is not JSON and does not retry it', async () => {
    const { fetch, calls } = fakeFetch({
      [key]: new Response('<html>', { status: 200 }),
    });
    const error = await fetchJson(testDeps({ fetch }), url, {}, policy).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({
      status: 200,
      message: 'api.short.io sent a response that is not JSON',
    });
    expect(calls).toHaveLength(1);
  });

  it('keeps a non-2xx answer whose body is not JSON, with no body', async () => {
    const { fetch, calls } = fakeFetch({
      [key]: new Response('nope', { status: 404 }),
    });
    const out = await fetchJson(testDeps({ fetch }), url, {}, policy);
    expect(out.res.status).toBe(404);
    expect(out.body).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('retries a non-2xx answer whose body read fails', async () => {
    const { fetch, calls } = fakeFetch({
      [key]: [
        brokenBodyReply(404, new TypeError('terminated')),
        jsonReply(404, { error: 'x' }),
      ],
    });
    const out = await fetchJson(testDeps({ fetch }), url, {}, policy);
    expect(out.body).toEqual({ error: 'x' });
    expect(calls).toHaveLength(2);
  });

  it('sends once when the policy allows one attempt', async () => {
    const { fetch, calls } = fakeFetch({
      [key]: brokenBodyReply(200, new TypeError('terminated')),
    });
    const deps = testDeps({ fetch });
    const error = await fetchJson(deps, url, {}, {
      maxAttempts: 1,
      retryOn403: false,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 0 });
    expect(calls).toHaveLength(1);
    expect(deps.sleeps).toEqual([]);
  });

  it('keeps the body of a 5xx that outlasted its retries', async () => {
    const { fetch } = fakeFetch({
      [key]: jsonReply(503, { error: { code: 'busy', message: 'later' } }),
    });
    const error = await fetchJson(testDeps({ fetch }), url, {}, policy).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({
      status: 503,
      message: 'api.short.io answered 503',
      body: { error: { code: 'busy', message: 'later' } },
    });
  });

  it.each([
    ['not JSON', () => new Response('down', { status: 503 })],
    ['unreadable', brokenBodyReply(503, new TypeError('terminated'))],
  ])('has no body for a final 5xx that is %s', async (_name, reply) => {
    const { fetch } = fakeFetch({ [key]: reply });
    const error = await fetchJson(testDeps({ fetch }), url, {}, policy).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ status: 503 });
    expect((error as HttpError).body).toBeUndefined();
  });

  it('still throws RateLimitedError for an exhausted 429', async () => {
    const { fetch } = fakeFetch({ [key]: jsonReply(429, {}) });
    await expect(
      fetchJson(testDeps({ fetch }), url, {}, policy),
    ).rejects.toBeInstanceOf(RateLimitedError);
  });

  it('paces before every attempt', async () => {
    const { fetch } = fakeFetch({
      [key]: [brokenBodyReply(200, new TypeError('x')), jsonReply(200, body)],
    });
    let waits = 0;
    const pacer = {
      wait: () => {
        waits += 1;
        return Promise.resolve();
      },
    } as unknown as Pacer;
    await fetchJson(testDeps({ fetch }), url, {}, policy, pacer);
    expect(waits).toBe(2);
  });
});

describe('a policy that retries rate limits only', () => {
  const only429 = { maxAttempts: 6, retryOn403: false, retryServer: false };
  const post = (deps: ReturnType<typeof testDeps>) =>
    fetchJson(deps, url, { method: 'POST' }, only429);

  it('retries a 429 with the usual delays', async () => {
    const { fetch, calls } = fakeFetch({
      [`POST ${url}`]: [
        jsonReply(429, {}, { 'retry-after': '3' }),
        jsonReply(200, { ok: true }),
      ],
    });
    const deps = testDeps({ fetch });
    expect((await post(deps)).body).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(deps.sleeps).toEqual([3000]);
  });

  it('gives up on 429 after six attempts', async () => {
    const { fetch, calls } = fakeFetch({ [`POST ${url}`]: jsonReply(429, {}) });
    const error = await post(testDeps({ fetch })).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).attempts).toBe(6);
    expect(calls).toHaveLength(6);
  });

  it('does not retry a 5xx', async () => {
    const { fetch, calls } = fakeFetch({
      [`POST ${url}`]: jsonReply(503, { success: false }),
    });
    const { res, body } = await post(testDeps({ fetch }));
    expect(res.status).toBe(503);
    expect(body).toEqual({ success: false });
    expect(calls).toHaveLength(1);
  });

  it('does not retry a network failure', async () => {
    let calls = 0;
    const deps = testDeps({
      fetch: () => {
        calls += 1;
        return Promise.reject(new TypeError('fetch failed'));
      },
    });
    await expect(post(deps)).rejects.toThrow('could not reach api.short.io');
    expect(calls).toBe(1);
  });

  it('does not retry a body that fails on the network', async () => {
    const { fetch, calls } = fakeFetch({
      [`POST ${url}`]: brokenBodyReply(200, new TypeError('terminated')),
    });
    await expect(post(testDeps({ fetch }))).rejects.toThrow(
      'could not reach api.short.io',
    );
    expect(calls).toHaveLength(1);
  });
});
