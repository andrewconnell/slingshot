import { request, Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CallbackError, startCallback, type Callback } from '../src/slingshot/callback.ts';

const ISSUER = 'https://links.example.com';
const SIGNED_IN = 'You are signed in. You can close this tab.';
const CANCELLED = 'Sign-in was cancelled. You can close this tab.';

const open: Callback[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((callback) => callback.close()));
  vi.restoreAllMocks();
});

async function start(timeoutMs = 10000): Promise<Callback> {
  const callback = await startCallback({ state: 's', issuer: ISSUER, timeoutMs });
  open.push(callback);
  return callback;
}

interface Answer {
  status: number | undefined;
  headers: Record<string, unknown>;
  body: string;
}

function send(url: string, method = 'GET'): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        body += chunk;
      });
      res.on('end', () => {
        resolve({ status: res.statusCode, headers: res.headers, body });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function query(callback: Callback, params: Record<string, string>): string {
  return `${callback.redirectUri}?${new URLSearchParams(params).toString()}`;
}

const OURS = { code: 'c', state: 's', iss: ISSUER };

async function stillWaiting(callback: Callback): Promise<void> {
  expect((await send(query(callback, OURS))).status).toBe(200);
  expect(await callback.code).toBe('c');
}

describe('startCallback', () => {
  it('returns the code', async () => {
    const callback = await start();
    const answer = await send(query(callback, OURS));
    expect(answer.status).toBe(200);
    expect(answer.body).toContain(SIGNED_IN);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(answer.headers.connection).toBe('close');
    expect(await callback.code).toBe('c');
  });

  it('has sent the page before a close can cut it off', async () => {
    const callback = await start();
    const answer = send(query(callback, OURS));
    await callback.code;
    await callback.close();
    expect((await answer).body).toContain(SIGNED_IN);
  });

  it('listens on 127.0.0.1 only', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen');
    const callback = await start();
    expect(callback.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(listen.mock.calls[0]?.slice(0, 2)).toEqual([0, '127.0.0.1']);
  });

  it('rejects when it cannot listen', async () => {
    vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server) {
      process.nextTick(() => this.emit('error', new Error('no address')));
      return this;
    });
    await expect(start()).rejects.toThrow('no address');
  });

  it.each<[string, Record<string, string>]>([
    ['a wrong state of the same length', { ...OURS, state: 'x' }],
    ['a wrong state of another length', { ...OURS, state: 'longer' }],
    ['no state', { code: 'c', iss: ISSUER }],
    ['a wrong iss', { ...OURS, iss: 'https://other.example' }],
    ['no iss', { code: 'c', state: 's' }],
    ['no code', { state: 's', iss: ISSUER }],
    ['an empty code', { ...OURS, code: '' }],
    ['a denial with a wrong state', { error: 'access_denied', state: 'x', iss: ISSUER }],
  ])('ignores a request with %s', async (_label, params) => {
    const callback = await start();
    expect((await send(query(callback, params))).status).toBe(400);
    await stillWaiting(callback);
  });

  it('answers 404 for another path and 405 for another method', async () => {
    const callback = await start();
    const root = new URL('/', callback.redirectUri).href;
    expect((await send(root)).status).toBe(404);
    // a path that is not a parseable URL reference
    expect((await send(`${root}/[`)).status).toBe(404);
    for (const method of ['HEAD', 'POST']) {
      const answer = await send(query(callback, OURS), method);
      expect(answer.status).toBe(405);
      expect(answer.headers.allow).toBe('GET');
    }
    await stillWaiting(callback);
  });

  it('reports a denial', async () => {
    const callback = await start();
    const answer = await send(
      query(callback, { error: 'access_denied', state: 's', iss: ISSUER }),
    );
    expect(answer.status).toBe(200);
    expect(answer.body).toContain(CANCELLED);
    await expect(callback.code).rejects.toBeInstanceOf(CallbackError);
    await expect(callback.code).rejects.toMatchObject({ reason: 'denied' });
  });

  it('never echoes the query', async () => {
    const callback = await start();
    const answer = await send(
      query(callback, {
        error: 'access_denied',
        error_description: '<b>x</b>',
        state: 's',
        iss: ISSUER,
      }),
    );
    expect(answer.body).not.toContain('<b>');
  });

  it('keeps its first outcome', async () => {
    const callback = await start();
    await send(query(callback, OURS));
    const later = await send(query(callback, { ...OURS, code: 'other' }));
    expect(later.status).toBe(400);
    expect(await callback.code).toBe('c');
  });

  it('times out', async () => {
    const callback = await start(20);
    await expect(callback.code).rejects.toMatchObject({ reason: 'timeout' });
    expect((await send(query(callback, OURS))).status).toBe(400);
  });

  it('leaves no timer behind', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const settled = await start();
      await send(query(settled, OURS));
      expect(vi.getTimerCount()).toBe(0);
      const closed = await start();
      await closed.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('close frees the port', async () => {
    const callback = await start();
    await callback.close();
    await callback.close();
    await expect(send(query(callback, OURS))).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
  });
});
