import { env } from 'cloudflare:workers';
import { kvDomainKey, parseDomainRecord } from '@andrewconnell/slingshot-core';
import { describe, expect, it, vi } from 'vitest';
import { KV_RECONCILE_DELAY_MS, kvTiming } from '../src/service/kv-sync';
import { callApi, createDomainViaApi, freshHost, newAccount, racingDb } from './helpers/api';
import { captureLogs } from './helpers/fetch-mock';

async function kvRecord(host: string): Promise<unknown> {
  return env.LINKS.get(kvDomainKey(host), 'json');
}

async function domainRowOf(host: string): Promise<Record<string, unknown> | null> {
  return env.DB.prepare('SELECT * FROM domain WHERE hostname = ?').bind(host).first();
}

async function insertLink(domainId: string): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.prepare(
    "INSERT INTO link (id, domain_id, slug, destination, created_at, updated_at) VALUES (?, ?, 'x', 'https://example.com/', ?, ?)",
  )
    .bind(crypto.randomUUID(), domainId, now, now)
    .run();
}

describe('create', () => {
  it('normalizes the hostname, defaults the fallback and writes KV', async () => {
    const { token } = await newAccount();
    const host = freshHost();
    const res = await callApi(token, 'POST', '/domains', { hostname: `${host.toUpperCase()}.` });
    expect(res.status).toBe(201);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body).toMatchObject({
      hostname: host,
      fallback: { kind: 'not-found' },
      rootDestination: null,
      defaultTemplate: null,
    });
    const record = parseDomainRecord(await kvRecord(host));
    expect(record).toEqual({ v: 1, id: res.body.id, fallback: { kind: 'not-found' } });
  });

  it('stores a Unicode hostname as punycode', async () => {
    const { token } = await newAccount();
    const input = `bücher-${crypto.randomUUID().slice(0, 8)}.example.net`;
    const res = await callApi(token, 'POST', '/domains', { hostname: input });
    expect(res.status).toBe(201);
    expect(res.body.hostname).toBe(new URL(`https://${input}`).hostname);
  });

  it('keeps a root destination and a redirect fallback in D1 and KV', async () => {
    const { token } = await newAccount();
    const host = freshHost();
    const res = await callApi(token, 'POST', '/domains', {
      hostname: host,
      rootDestination: 'https://example.com/home',
      fallback: { kind: 'redirect', url: 'https://example.com/404' },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      rootDestination: 'https://example.com/home',
      fallback: { kind: 'redirect', url: 'https://example.com/404' },
    });
    expect(parseDomainRecord(await kvRecord(host))).toEqual({
      v: 1,
      id: res.body.id,
      rootDestination: 'https://example.com/home',
      fallback: { kind: 'redirect', url: 'https://example.com/404' },
    });
  });

  it('refuses a hostname that exists, in any account', async () => {
    const first = await newAccount();
    const second = await newAccount();
    const host = await createDomainViaApi(first.token);
    const res = await callApi(second.token, 'POST', '/domains', { hostname: host });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('domain_exists');
  });

  it('refuses the admin hostname', async () => {
    const { token } = await newAccount();
    const res = await callApi(token, 'POST', '/domains', { hostname: 'Example.Test' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('admin_hostname');
    expect(res.body.error.message).toBe('The admin hostname cannot be a shortlink domain.');
  });

  it.each([
    ['a path', { hostname: 'aconn.me/x' }],
    ['an IP address', { hostname: '1.2.3.4' }],
    ['an unknown key', { hostname: 'a.test', extra: 1 }],
    ['a redirect without a url', { hostname: 'a.test', fallback: { kind: 'redirect' } }],
  ])('refuses %s', async (_label, body) => {
    const { token } = await newAccount();
    const res = await callApi(token, 'POST', '/domains', body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_request');
  });

  it('says what a hostname must be', async () => {
    const { token } = await newAccount();
    const res = await callApi(token, 'POST', '/domains', { hostname: '1.2.3.4' });
    expect(res.body.error.message).toBe('hostname must be a DNS name such as aconn.me');
  });

  it('still answers 201 when KV is down, and logs it', async () => {
    const { token } = await newAccount();
    const host = freshHost();
    const failing = {
      put: async () => {
        throw new Error('kv down');
      },
      delete: async () => {
        throw new Error('kv down');
      },
    } as unknown as KVNamespace;
    const logs = captureLogs();
    const res = await callApi(token, 'POST', '/domains', { hostname: host }, { LINKS: failing });
    expect(res.status).toBe(201);
    expect(await domainRowOf(host)).not.toBeNull();
    expect(logs.text()).toContain('kv sync failed');
  });
});

describe('read', () => {
  it('lists the account domains by hostname, and not another account', async () => {
    const mine = await newAccount();
    const theirs = await newAccount();
    const hosts = [`b-${freshHost()}`, `a-${freshHost()}`];
    for (const host of hosts) {
      await createDomainViaApi(mine.token, host);
    }
    const other = await createDomainViaApi(theirs.token);
    const res = await callApi(mine.token, 'GET', '/domains');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body.domains.map((d: { hostname: string }) => d.hostname)).toEqual(
      [...hosts].sort(),
    );
    expect(JSON.stringify(res.body)).not.toContain(other);
  });

  it('gets one domain, with Unicode and uppercase hostnames normalized', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const res = await callApi(token, 'GET', `/domains/${host.toUpperCase()}`);
    expect(res.status).toBe(200);
    expect(res.body.hostname).toBe(host);
  });

  it.each(['GET', 'PATCH', 'DELETE'])('%s of another account domain is 404', async (method) => {
    const mine = await newAccount();
    const theirs = await newAccount();
    const host = await createDomainViaApi(theirs.token);
    const before = await domainRowOf(host);
    const res = await callApi(
      mine.token,
      method,
      `/domains/${host}`,
      method === 'PATCH' ? { rootDestination: 'https://example.com/x' } : undefined,
    );
    expect(res.status).toBe(404);
    expect(res.body.error).toEqual({ code: 'not_found', message: 'No such domain.' });
    expect(await domainRowOf(host)).toEqual(before);
  });

  it('answers 404 for a hostname that is not valid', async () => {
    const { token } = await newAccount();
    const res = await callApi(token, 'GET', '/domains/a%20b');
    expect(res.status).toBe(404);
  });
});

describe('update', () => {
  it('changes the root destination in D1 and KV', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const before = (await callApi(token, 'GET', `/domains/${host}`)).body;
    // only Date is faked, so D1 and KV still run in real time
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(before.updatedAt) + 5000 });
    const res = await callApi(token, 'PATCH', `/domains/${host}`, {
      rootDestination: 'https://example.com/home',
    });
    vi.useRealTimers();
    expect(res.status).toBe(200);
    expect(res.body.rootDestination).toBe('https://example.com/home');
    expect(res.body.updatedAt).not.toBe(before.updatedAt);
    expect(res.body.createdAt).toBe(before.createdAt);
    expect(parseDomainRecord(await kvRecord(host))).toMatchObject({
      rootDestination: 'https://example.com/home',
    });
  });

  it('stores a non-ASCII URL as its href, which the redirect Worker accepts', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const res = await callApi(token, 'PATCH', `/domains/${host}`, {
      rootDestination: 'https://example.com/café',
    });
    expect(res.status).toBe(200);
    expect(res.body.rootDestination).toBe('https://example.com/caf%C3%A9');
    expect(parseDomainRecord(await kvRecord(host))).not.toBeNull();
  });

  it('changes the fallback, then clears the root destination', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    await callApi(token, 'PATCH', `/domains/${host}`, {
      rootDestination: 'https://example.com/home',
    });
    const res = await callApi(token, 'PATCH', `/domains/${host}`, {
      rootDestination: null,
      fallback: { kind: 'redirect', url: 'https://example.com/404' },
    });
    expect(res.status).toBe(200);
    expect(res.body.rootDestination).toBeNull();
    expect(parseDomainRecord(await kvRecord(host))).toEqual({
      v: 1,
      id: res.body.id,
      fallback: { kind: 'redirect', url: 'https://example.com/404' },
    });
    const back = await callApi(token, 'PATCH', `/domains/${host}`, {
      fallback: { kind: 'not-found' },
    });
    expect(back.body.fallback).toEqual({ kind: 'not-found' });
  });

  it.each([
    ['an empty body', {}, 'Send at least one field to change.'],
    ['a hostname change', { hostname: 'x.test' }, undefined],
  ])('refuses %s', async (_label, body, message) => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const res = await callApi(token, 'PATCH', `/domains/${host}`, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_request');
    if (message !== undefined) {
      expect(res.body.error.message).toBe(message);
    }
  });

  it('refuses a default template until templates exist, and clears with null', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const bad = await callApi(token, 'PATCH', `/domains/${host}`, { defaultTemplate: 'nope' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('unknown_template');
    const ok = await callApi(token, 'PATCH', `/domains/${host}`, { defaultTemplate: null });
    expect(ok.status).toBe(200);
    expect(ok.body.defaultTemplate).toBeNull();
  });

  it('answers 404 when the domain is deleted between the read and the write', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const db = racingDb(async (raw) => {
      await raw.prepare('DELETE FROM domain WHERE hostname = ?').bind(host).run();
    });
    const res = await callApi(
      token,
      'PATCH',
      `/domains/${host}`,
      { rootDestination: 'https://example.com/x' },
      { DB: db },
    );
    expect(res.status).toBe(404);
  });

  it('survives a late write-back of the old record (Decision 20)', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const old = await kvRecord(host);
    vi.spyOn(kvTiming, 'sleep').mockImplementation(async (ms) => {
      if (ms === KV_RECONCILE_DELAY_MS) {
        await env.LINKS.put(kvDomainKey(host), JSON.stringify(old));
      }
    });
    const res = await callApi(token, 'PATCH', `/domains/${host}`, {
      rootDestination: 'https://example.com/new',
    });
    expect(res.status).toBe(200);
    expect(kvTiming.sleep).toHaveBeenCalledWith(KV_RECONCILE_DELAY_MS);
    expect(parseDomainRecord(await kvRecord(host))).toMatchObject({
      rootDestination: 'https://example.com/new',
    });
  });
});

describe('delete', () => {
  it('deletes a domain without links, and its KV record', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const res = await callApi(token, 'DELETE', `/domains/${host}`);
    expect(res.status).toBe(204);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await domainRowOf(host)).toBeNull();
    expect(await kvRecord(host)).toBeNull();
  });

  it('removes a record that a late write-back restored', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const old = await kvRecord(host);
    vi.spyOn(kvTiming, 'sleep').mockImplementation(async (ms) => {
      if (ms === KV_RECONCILE_DELAY_MS) {
        await env.LINKS.put(kvDomainKey(host), JSON.stringify(old));
      }
    });
    const res = await callApi(token, 'DELETE', `/domains/${host}`);
    expect(res.status).toBe(204);
    expect(kvTiming.sleep).toHaveBeenCalledWith(KV_RECONCILE_DELAY_MS);
    expect(await kvRecord(host)).toBeNull();
  });

  it('refuses a domain that has links', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const row = await domainRowOf(host);
    await insertLink(row!.id as string);
    const res = await callApi(token, 'DELETE', `/domains/${host}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('domain_in_use');
    expect(res.body.error.message).toContain('1 link');
    expect(await domainRowOf(host)).not.toBeNull();
    expect(await kvRecord(host)).not.toBeNull();
  });

  it('says how many links a domain has', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const row = await domainRowOf(host);
    await insertLink(row!.id as string);
    await env.DB.prepare(
      "INSERT INTO link (id, domain_id, slug, destination, created_at, updated_at) VALUES (?, ?, 'y', 'https://example.com/', 'now', 'now')",
    )
      .bind(crypto.randomUUID(), row!.id)
      .run();
    const res = await callApi(token, 'DELETE', `/domains/${host}`);
    expect(res.body.error.message).toBe('This domain has 2 links. Delete or move them first.');
  });

  it('refuses when a link lands after the count (foreign key)', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const row = await domainRowOf(host);
    const db = racingDb((raw) => insertLinkOn(raw, row!.id as string));
    const res = await callApi(token, 'DELETE', `/domains/${host}`, undefined, { DB: db });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('domain_in_use');
    expect(await domainRowOf(host)).not.toBeNull();
  });

  it('lets an unrelated D1 error through as a 500', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const db = {
      prepare: (query: string) => env.DB.prepare(query),
      batch: async () => {
        throw new Error('d1 down');
      },
    } as unknown as D1Database;
    captureLogs();
    const res = await callApi(token, 'DELETE', `/domains/${host}`, undefined, { DB: db });
    expect(res.status).toBe(500);
  });
});

async function insertLinkOn(db: D1Database, domainId: string): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO link (id, domain_id, slug, destination, created_at, updated_at) VALUES (?, ?, 'r', 'https://example.com/', ?, ?)",
    )
    .bind(crypto.randomUUID(), domainId, now, now)
    .run();
}

describe('loops', () => {
  it.each([
    ['a root destination', (h: string) => ({ rootDestination: `https://${h}/` })],
    ['a fallback', (h: string) => ({ fallback: { kind: 'redirect', url: `http://${h}./x?y=1` } })],
  ])('refuses %s on the domain itself at create', async (_label, body) => {
    const { token } = await newAccount();
    const host = freshHost();
    const res = await callApi(token, 'POST', '/domains', { hostname: host, ...body(host) });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('destination_loops');
    expect(await domainRowOf(host)).toBeNull();
  });

  it.each([
    ['a root destination', (h: string) => ({ rootDestination: `https://${h.toUpperCase()}/a` })],
    ['a fallback', (h: string) => ({ fallback: { kind: 'redirect', url: `https://${h}/` } })],
  ])('refuses %s on the domain itself at update', async (_label, body) => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const res = await callApi(token, 'PATCH', `/domains/${host}`, body(host));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('destination_loops');
    expect(await domainRowOf(host)).toMatchObject({
      root_destination: null,
      fallback_kind: 'not-found',
    });
  });

  it('accepts a subdomain of the domain', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const res = await callApi(token, 'PATCH', `/domains/${host}`, {
      rootDestination: `https://www.${host}/`,
      fallback: { kind: 'redirect', url: `https://www.${host}/missing` },
    });
    expect(res.status).toBe(200);
  });
});
