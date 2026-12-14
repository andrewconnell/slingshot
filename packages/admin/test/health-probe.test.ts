import { afterEach, describe, expect, it, vi } from 'vitest';
import { HEALTHY_STATUS } from '../src/reports/service';
import { OG_USER_AGENT } from '../src/og/fetch';
import {
  classifyStatus,
  HEALTH_STATUSES,
  probeDestination,
} from '../src/health/probe';
import { mapLimit } from '../src/health/pool';
import { captureLogs, mockFetch } from './helpers/fetch-mock';

const redirect = (location: string | null, status = 302) =>
  new Response(null, {
    status,
    headers: location === null ? {} : { location },
  });

afterEach(() => vi.restoreAllMocks());

describe('classifyStatus', () => {
  it.each([
    [200, 'ok'],
    [204, 'ok'],
    [304, 'ok'],
    [404, 'not_found'],
    [410, 'not_found'],
    [401, 'denied'],
    [403, 'denied'],
    [429, 'denied'],
    [400, 'client_error'],
    [418, 'client_error'],
    [500, 'server_error'],
    [503, 'server_error'],
    [530, 'dns_error'],
    [199, 'unreachable'],
    [600, 'unreachable'],
  ])('%i is %s', (code, status) => {
    expect(classifyStatus(code)).toBe(status);
  });

  it('keeps the healthy status first', () => {
    expect(HEALTH_STATUSES[0]).toBe(HEALTHY_STATUS);
  });
});

describe('probeDestination', () => {
  it('requests with fixed headers and cancels the body', async () => {
    const logs = captureLogs();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('x'));
      },
      cancel() {
        cancelled = true;
      },
    });
    const { calls } = mockFetch({
      'GET https://ok.example.com/': () => new Response(body, { status: 200 }),
    });
    expect(await probeDestination('https://ok.example.com/')).toEqual({
      status: 'ok',
      httpStatus: 200,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('GET');
    expect(calls[0]!.redirect).toBe('manual');
    expect(calls[0]!.headers.get('user-agent')).toBe(OG_USER_AGENT);
    expect(calls[0]!.headers.get('accept')).toBe('*/*');
    expect(cancelled).toBe(true);
    expect(logs.text()).toBe('');
  });

  it('follows a relative redirect', async () => {
    mockFetch({
      'GET https://a.example.com/x': () => redirect('/y', 301),
      'GET https://a.example.com/y': () => new Response('', { status: 200 }),
    });
    expect(await probeDestination('https://a.example.com/x')).toEqual({
      status: 'ok',
      httpStatus: 200,
    });
  });

  it.each([
    [404, 'not_found'],
    [403, 'denied'],
    [503, 'server_error'],
    [530, 'dns_error'],
  ])('maps %i to %s', async (code, status) => {
    mockFetch({
      'GET https://s.example.com/': () => new Response('', { status: code }),
    });
    expect(await probeDestination('https://s.example.com/')).toEqual({
      status,
      httpStatus: code,
    });
  });

  it('detects a redirect loop', async () => {
    mockFetch({
      'GET https://l.example.com/a': () => redirect('/b'),
      'GET https://l.example.com/b': () => redirect('/a'),
    });
    expect(await probeDestination('https://l.example.com/a')).toEqual({
      status: 'redirect_loop',
      httpStatus: 302,
    });
  });

  it('stops after six fetches of distinct redirects', async () => {
    const { calls } = mockFetch({
      'GET https://m.example.com/0': () => redirect('/1'),
      'GET https://m.example.com/1': () => redirect('/2'),
      'GET https://m.example.com/2': () => redirect('/3'),
      'GET https://m.example.com/3': () => redirect('/4'),
      'GET https://m.example.com/4': () => redirect('/5'),
      'GET https://m.example.com/5': () => redirect('/6'),
    });
    expect(await probeDestination('https://m.example.com/0')).toEqual({
      status: 'too_many_redirects',
      httpStatus: 302,
    });
    expect(calls).toHaveLength(6);
  });

  it.each([null, 'http://['])('flags a bad Location %s', async (location) => {
    mockFetch({ 'GET https://b.example.com/': () => redirect(location) });
    expect(await probeDestination('https://b.example.com/')).toEqual({
      status: 'bad_redirect',
      httpStatus: 302,
    });
  });

  it('refuses a blocked URL without fetching', async () => {
    const { calls } = mockFetch({});
    expect(await probeDestination('http://localhost/x')).toEqual({
      status: 'blocked_url',
      httpStatus: null,
    });
    expect(calls).toHaveLength(0);
  });

  it('refuses a redirect to a private host', async () => {
    const { calls } = mockFetch({
      'GET https://r.example.com/': () => redirect('http://127.0.0.1/'),
    });
    expect(await probeDestination('https://r.example.com/')).toEqual({
      status: 'blocked_url',
      httpStatus: null,
    });
    expect(calls).toHaveLength(1);
  });

  it('tells a DNS failure from another network failure', async () => {
    const logs = captureLogs();
    mockFetch({
      'GET https://d.example.com/': () => {
        throw new TypeError('DNS lookup failed');
      },
      'GET https://n.example.com/': () => {
        throw new TypeError('Network connection lost');
      },
    });
    expect(await probeDestination('https://d.example.com/')).toEqual({
      status: 'dns_error',
      httpStatus: null,
    });
    expect(await probeDestination('https://n.example.com/')).toEqual({
      status: 'unreachable',
      httpStatus: null,
    });
    expect(logs.text()).toBe('');
  });

  it('treats a thrown non-Error as unreachable', async () => {
    mockFetch({
      'GET https://e.example.com/': () => {
        throw 'dns';
      },
    });
    expect(await probeDestination('https://e.example.com/')).toEqual({
      status: 'unreachable',
      httpStatus: null,
    });
  });

  it('times out the whole chain', async () => {
    const { calls } = mockFetch({
      'GET https://t.example.com/': () => new Promise<Response>(() => {}),
    });
    expect(
      await probeDestination('https://t.example.com/', { timeoutMs: 50 }),
    ).toEqual({ status: 'timeout', httpStatus: null });
    expect(calls[0]!.signal.aborted).toBe(true);
  });

  it('still answers when the body cannot be cancelled', async () => {
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        throw new Error('boom');
      },
    });
    mockFetch({
      'GET https://c.example.com/': () => new Response(body, { status: 200 }),
    });
    expect(await probeDestination('https://c.example.com/')).toEqual({
      status: 'ok',
      httpStatus: 200,
    });
  });

  it('times the chain as a whole, not each hop', async () => {
    const slow = (to: string | null) => async () => {
      await new Promise((r) => setTimeout(r, 60));
      return to === null ? new Response('', { status: 200 }) : redirect(to);
    };
    const { calls } = mockFetch({
      'GET https://w.example.com/a': slow('/b'),
      'GET https://w.example.com/b': slow(null),
    });
    expect(
      await probeDestination('https://w.example.com/a', { timeoutMs: 100 }),
    ).toEqual({ status: 'timeout', httpStatus: null });
    expect(calls).toHaveLength(2);
  });

  it('logs nothing for any failure class', async () => {
    const logs = captureLogs();
    mockFetch({
      'GET https://secret-host.example.com/404': () => new Response('', { status: 404 }),
      'GET https://secret-host.example.com/loop': () => redirect('/loop'),
      'GET https://secret-host.example.com/bad': () => redirect(null),
      'GET https://secret-host.example.com/blocked': () => redirect('http://127.0.0.1/'),
      'GET https://secret-host.example.com/throw': () => {
        throw new TypeError('failed https://secret-host.example.com/throw');
      },
      'GET https://secret-host.example.com/hang': () => new Promise<Response>(() => {}),
    });
    for (const path of ['404', 'loop', 'bad', 'blocked', 'throw']) {
      await probeDestination(`https://secret-host.example.com/${path}`);
    }
    await probeDestination('https://secret-host.example.com/hang', { timeoutMs: 20 });
    await probeDestination('http://localhost/x');
    expect(logs.text()).toBe('');
  });
});

describe('mapLimit', () => {
  it('runs exactly six at once, in input order', async () => {
    let pending = 0;
    let peak = 0;
    const waiting: Array<() => void> = [];
    const items = Array.from({ length: 20 }, (_, i) => i);
    const result = await mapLimit(items, 6, async (n) => {
      pending++;
      peak = Math.max(peak, pending);
      // Hold until six are pending, or no more can start.
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length === 6) waiting.splice(0).forEach((r) => r());
        else setTimeout(() => waiting.splice(0).forEach((r) => r()), 20);
      });
      pending--;
      return n * 2;
    });
    expect(peak).toBe(6);
    expect(result).toEqual(items.map((n) => n * 2));
  });

  it('rejects when fn rejects', async () => {
    await expect(
      mapLimit([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error('nope');
        return n;
      }),
    ).rejects.toThrow('nope');
  });

  it.each([0, -1, Number.NaN, 1.5])('rejects the limit %s', async (limit) => {
    await expect(mapLimit([1], limit, async (n) => n)).rejects.toThrow(RangeError);
  });

  it('handles an empty list', async () => {
    expect(await mapLimit([], 6, async (n) => n)).toEqual([]);
  });
});
