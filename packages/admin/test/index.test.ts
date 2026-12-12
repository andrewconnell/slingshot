import { createExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { captureLogs } from './helpers/fetch-mock';

describe('fetch', () => {
  it('answers 421 for another host', async () => {
    const res = await exports.default.fetch('https://other.test/');
    expect(res.status).toBe(421);
    expect(await res.text()).toBe('Misdirected Request');
  });

  it.each([
    ['GET', 'http://example.test/.well-known/oauth-authorization-server'],
    ['GET', 'https://other.test/.well-known/oauth-authorization-server'],
    ['POST', 'https://other.test/oauth/register'],
  ])('answers 421 for %s %s before the OAuth routes', async (method, url) => {
    const res = await exports.default.fetch(url, { method });
    expect(res.status).toBe(421);
    expect(await res.text()).toBe('Misdirected Request');
  });

  // undefined: the setting is unset, and the check throws a TypeError,
  // not a ConfigError. It must fail closed the same way.
  it.each([
    '',
    'Not A Hostname',
    undefined as unknown as string,
  ])('answers 500 when the hostname is %j', async (hostname) => {
    const logs = captureLogs();
    const res = await worker.fetch(
      new Request('https://example.test/'),
      { ...env, CLOUDFLARE_WORKER_ADMIN_HOSTNAME: hostname },
      createExecutionContext(),
    );
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(
      'The admin Worker is not configured. Set CLOUDFLARE_WORKER_ADMIN_HOSTNAME.',
    );
    expect(logs.text()).toBe('admin hostname not configured');
  });

  it('answers 404 not_found for an unknown page', async () => {
    const res = await exports.default.fetch('https://example.test/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: 'not_found', message: 'Not found.' } });
  });
});
