import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import {
  kvDomainKey,
  kvLinkKey,
  LINK_KV_TTL_SECONDS,
  linkRecordFromRow,
  domainRecordFromRow,
  parseDomainRecord,
  parseLinkRecord,
  type DomainRow,
  type LinkRow,
} from '@andrewconnell/slingshot-core';
import { createRoute, z } from '@hono/zod-openapi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiApp } from '../src/api/app';
import { serviceContext } from '../src/api/context';
import { actorOf, type ServiceContext } from '../src/service/context';
import { isConstraintError, rethrowAs, toD1Time } from '../src/service/d1-errors';
import { ApiFailure } from '../src/service/errors';
import {
  KV_RECONCILE_DELAY_MS,
  KV_RETRY_DELAY_MS,
  kvTiming,
  reconcileDomainKv,
  reconcileLinkKv,
  removeDomainKv,
  removeLinkKv,
  scheduleDomainReconcile,
  scheduleLinkReconcile,
  servableDomainRecord,
  servableLinkRecord,
  sleep,
  syncDomainKv,
  syncLinkKv,
} from '../src/service/kv-sync';
import {
  HttpUrl,
  IsoDateTime,
  parseHostnameInput,
  TagList,
  UtmPatch,
  UtmSchema,
} from '../src/service/schemas';
import { callApi, freshHost, newAccount, racingDb } from './helpers/api';
import { captureLogs } from './helpers/fetch-mock';

const TOKEN_PROPS = { v: 1, via: 'api_token', accountId: 'a', tokenId: 't' } as const;

// An execution context carrying API-token props, as guardApi hands the
// API app.
function apiCtx(): ExecutionContext {
  return Object.assign(createExecutionContext(), { props: TOKEN_PROPS });
}

function linkRow(overrides: Partial<LinkRow> = {}): LinkRow {
  return {
    id: crypto.randomUUID(),
    destination: 'https://example.com/',
    title: null,
    status: 302,
    utm_source: null,
    utm_medium: null,
    utm_campaign: null,
    utm_term: null,
    utm_content: null,
    starts_at: null,
    expires_at: null,
    expired_destination: null,
    og_title: null,
    og_description: null,
    og_image: null,
    og_site_name: null,
    og_title_override: null,
    og_description_override: null,
    og_image_override: null,
    og_site_name_override: null,
    og_passthrough: 0,
    created_at: '2026-12-12T00:00:00.000Z',
    ...overrides,
  };
}

function domainRow(overrides: Partial<DomainRow> = {}): DomainRow {
  return {
    id: crypto.randomUUID(),
    root_destination: 'https://example.com/',
    fallback_kind: 'not-found',
    fallback_url: null,
    ...overrides,
  };
}

// A LINKS binding whose put and delete fail `failures` times, then
// succeed.
function flakyKv(failures: number): {
  kv: KVNamespace;
  put: ReturnType<typeof vi.fn>;
  del: ReturnType<typeof vi.fn>;
} {
  let putLeft = failures;
  let delLeft = failures;
  const put = vi.fn(async () => {
    if (putLeft-- > 0) throw new Error('kv down');
  });
  const del = vi.fn(async () => {
    if (delLeft-- > 0) throw new Error('kv down');
  });
  return { kv: { put, delete: del } as unknown as KVNamespace, put, del };
}

// The one sleep ran after the first call and before the second.
function expectBetween(call: ReturnType<typeof vi.fn>, sleep: unknown): void {
  const [first, second] = call.mock.invocationCallOrder;
  const [slept] = vi.mocked(sleep as () => Promise<void>).mock.invocationCallOrder;
  expect(first).toBeLessThan(slept!);
  expect(slept).toBeLessThan(second!);
}

function withLinks(kv: KVNamespace): Env {
  return { ...env, LINKS: kv };
}

const brokenDb = {
  prepare() {
    throw new Error('d1 down');
  },
} as unknown as D1Database;

describe('actorOf', () => {
  it('maps an OAuth caller to its identity', () => {
    expect(
      actorOf({ v: 1, via: 'oauth', accountId: 'a', identityId: 'i', identityKey: 'github:1' }),
    ).toEqual({ kind: 'identity', id: 'i' });
  });

  it('maps an API-token caller to its token', () => {
    expect(actorOf(TOKEN_PROPS)).toEqual({ kind: 'api_token', id: 't' });
  });
});

describe('isConstraintError', () => {
  const unique = new Error('D1_ERROR: UNIQUE constraint failed: link.shortio_id: SQLITE_CONSTRAINT');

  it('matches the kind and target', () => {
    expect(isConstraintError(unique, 'UNIQUE', 'link.shortio_id')).toBe(true);
  });

  it('refuses another target', () => {
    expect(isConstraintError(unique, 'UNIQUE', 'link.domain_id')).toBe(false);
  });

  it('matches the kind alone', () => {
    expect(isConstraintError(new Error('FOREIGN KEY constraint failed'), 'FOREIGN KEY')).toBe(true);
  });

  it('refuses another kind', () => {
    expect(isConstraintError(unique, 'FOREIGN KEY')).toBe(false);
  });

  it('refuses a value that is not an Error', () => {
    expect(isConstraintError('UNIQUE constraint failed', 'UNIQUE')).toBe(false);
  });
});

describe('rethrowAs', () => {
  const taken = () => new ApiFailure(409, 'shortio_id_taken', 'taken');

  it('throws the failure of the first matching rule', () => {
    const err = new Error('UNIQUE constraint failed: link.shortio_id');
    let thrown: unknown;
    try {
      rethrowAs(err, [
        { kind: 'FOREIGN KEY', failure: () => new ApiFailure(400, 'unknown_domain', 'x') },
        { kind: 'UNIQUE', target: 'link.shortio_id', failure: taken },
      ]);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(ApiFailure);
    expect(thrown).toMatchObject({ status: 409, code: 'shortio_id_taken', message: 'taken' });
  });

  it('rethrows the same error when no rule matches', () => {
    const err = new Error('d1 down');
    let thrown: unknown;
    try {
      rethrowAs(err, [{ kind: 'UNIQUE', failure: taken }]);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBe(err);
  });
});

describe('toD1Time', () => {
  it('writes UTC with milliseconds', () => {
    expect(toD1Time(new Date('2026-12-12T00:00:00Z'))).toBe('2026-12-12T00:00:00.000Z');
  });

  it.each([
    ['year 10000', new Date(Date.UTC(10000, 0, 1))],
    ['an invalid date', new Date(NaN)],
  ])('refuses %s', (_label, date) => {
    let thrown: unknown;
    try {
      toD1Time(date);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(ApiFailure);
    expect(thrown).toMatchObject({ status: 400, code: 'invalid_schedule' });
  });
});

describe('parseHostnameInput', () => {
  it.each([
    ['Aconn.ME.', 'aconn.me'],
    ['bücher.example', 'xn--bcher-kva.example'],
  ])('normalizes %j to %j', (input, expected) => {
    expect(parseHostnameInput(input)).toBe(expected);
  });

  it.each([
    '',
    'aconn.me/x',
    'user@aconn.me',
    'aconn.me:8080',
    'a b.com',
    // new URL reads a backslash as a slash
    'aconn.me\\evil',
    'localhost',
    '1.2.3.4',
    // both make new URL throw
    '%zz.example',
    'example.123',
  ])('refuses %j', (input) => {
    expect(parseHostnameInput(input)).toBeNull();
  });
});

describe('HttpUrl', () => {
  it.each([
    ['https://x.test/a', 'https://x.test/a'],
    ['https://Bücher.example/ä b', 'https://xn--bcher-kva.example/%C3%A4%20b'],
  ])('normalizes %j to its href', (input, href) => {
    expect(HttpUrl.safeParse(input)).toEqual({ success: true, data: href });
  });

  const SPACES = 'must not contain control characters or surrounding spaces';
  const SCHEME = 'must be an http or https URL';
  const LENGTH = 'must be at most 2048 characters once normalized';

  it.each([
    ['a javascript: URL', 'javascript:alert(1)', SCHEME],
    ['text that is not a URL', 'not a url', SCHEME],
    ['a tab', 'https://x.test/a\tb', SPACES],
    ['a leading space', ' https://x.test/', SPACES],
    ['2049 ASCII characters', `https://x.test/${'a'.repeat(2049 - 'https://x.test/'.length)}`, LENGTH],
    ['a short URL whose href is over 2048', `https://x.test/${'é'.repeat(400)}`, LENGTH],
  ])('refuses %s', (_label, input, message) => {
    const result = HttpUrl.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((issue) => issue.message)).toEqual([message]);
  });
});

describe('IsoDateTime', () => {
  it('normalizes to UTC with milliseconds', () => {
    expect(IsoDateTime.safeParse('2026-12-12T01:00:00+01:00')).toEqual({
      success: true,
      data: '2026-12-12T00:00:00.000Z',
    });
  });

  it.each([
    ['a day that does not exist', '2026-02-30T00:00:00Z'],
    ['no offset', '2026-12-12T00:00:00'],
    ['a UTC year of 10000', '9999-12-31T23:00:00-05:00'],
    ['text that is not a date', 'soon'],
  ])('refuses %s', (_label, input) => {
    expect(IsoDateTime.safeParse(input).success).toBe(false);
  });
});

describe('TagList', () => {
  it('trims and drops duplicates, keeping input order', () => {
    expect(TagList.parse(['a', ' a ', 'b'])).toEqual(['a', 'b']);
  });

  it('refuses a control character', () => {
    expect(TagList.safeParse(['a\nb']).success).toBe(false);
  });

  it('refuses more than 20 tags', () => {
    expect(TagList.safeParse(Array.from({ length: 21 }, (_, i) => `t${i}`)).success).toBe(false);
  });
});

describe('shared schemas in an OpenAPI route', () => {
  function schemaApp() {
    const app = createApiApp();
    app.openapi(
      createRoute({
        method: 'post',
        path: '/schemas',
        request: {
          body: {
            required: true,
            content: {
              'application/json': {
                schema: z.strictObject({ url: HttpUrl, at: IsoDateTime, tags: TagList, utm: UtmPatch }),
              },
            },
          },
        },
        responses: {
          200: {
            description: 'ok',
            content: {
              'application/json': {
                schema: z.object({
                  url: z.string(),
                  at: z.string(),
                  tags: z.array(z.string()),
                  utm: UtmSchema,
                }),
              },
            },
          },
        },
      }),
      (c) =>
        c.json(
          {
            ...c.req.valid('json'),
            utm: { source: null, medium: null, campaign: null, term: null, content: null },
          },
          200,
        ),
    );
    return app;
  }

  it('generates an OpenAPI document with a uri format', () => {
    const doc = schemaApp().getOpenAPI31Document({
      openapi: '3.1.0',
      info: { title: 't', version: '0' },
    });
    const body = doc.paths?.['/api/schemas']?.post?.requestBody;
    // reason: the generated document is loosely typed
    const schema = (body as any).content['application/json'].schema;
    expect(schema.properties.url.format).toBe('uri');
    expect(schema.properties.at.format).toBe('date-time');
  });

  it('answers with the normalized values', async () => {
    const res = await schemaApp().fetch(
      new Request('https://example.test/api/schemas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: 'https://Bücher.example/ä',
          at: '2026-12-12T01:00:00+01:00',
          tags: ['a', 'a'],
          utm: {},
        }),
      }),
      env,
      apiCtx(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      url: 'https://xn--bcher-kva.example/%C3%A4',
      at: '2026-12-12T00:00:00.000Z',
      tags: ['a'],
      utm: { source: null, medium: null, campaign: null, term: null, content: null },
    });
  });
});

describe('servable records', () => {
  it('returns the link record', () => {
    const row = linkRow();
    expect(servableLinkRecord(row)).toEqual(linkRecordFromRow(row));
  });

  it('throws for a link row the redirect Worker would refuse', () => {
    expect(() => servableLinkRecord(linkRow({ destination: 'https://x.test/é' }))).toThrow(
      'link row would be unservable',
    );
  });

  it('returns the domain record', () => {
    const row = domainRow();
    expect(servableDomainRecord(row)).toEqual(domainRecordFromRow(row));
  });

  it('throws for a domain row the redirect Worker would refuse', () => {
    expect(() =>
      servableDomainRecord(domainRow({ fallback_kind: 'redirect', fallback_url: 'https://x.test/é' })),
    ).toThrow('domain row would be unservable');
  });
});

describe('link KV sync', () => {
  const key = kvLinkKey('aconn.me', 'Ab');

  it('writes the record with the 14-day TTL', async () => {
    const row = linkRow();
    expect(await syncLinkKv(env, 'aconn.me', 'Ab', row)).toBe(true);
    expect(parseLinkRecord(await env.LINKS.get(key, 'json'))).toEqual(linkRecordFromRow(row));
    const { keys } = await env.LINKS.list({ prefix: key });
    const expected = Math.floor(Date.now() / 1000) + LINK_KV_TTL_SECONDS;
    expect(Math.abs(keys[0]!.expiration! - expected)).toBeLessThanOrEqual(60);
  });

  it('removes the record', async () => {
    await syncLinkKv(env, 'aconn.me', 'Ab', linkRow());
    expect(await removeLinkKv(env, 'aconn.me', 'Ab', 'id')).toBe(true);
    expect(await env.LINKS.get(key)).toBeNull();
  });

  it.each([
    ['a non-http destination', { destination: 'ftp://x.test/' }],
    ['a created_at without an offset', { created_at: '2026-12-12 00:00:00' }],
  ])('deletes the key for an unservable row (%s)', async (_label, overrides) => {
    await syncLinkKv(env, 'aconn.me', 'Ab', linkRow());
    const logs = captureLogs();
    const row = linkRow(overrides);
    expect(await syncLinkKv(env, 'aconn.me', 'Ab', row)).toBe(false);
    expect(await env.LINKS.get(key)).toBeNull();
    expect(logs.text()).toContain('unservable link row');
    expect(logs.text()).toContain(row.id);
  });

  it('retries a failed put once, after the spacing delay, then gives up', async () => {
    const { kv, put } = flakyKv(2);
    const logs = captureLogs();
    const row = linkRow({ destination: 'https://secret.example/path' });
    expect(await syncLinkKv(withLinks(kv), 'aconn.me', 'Ab', row)).toBe(false);
    expect(put).toHaveBeenCalledTimes(2);
    expect(kvTiming.sleep).toHaveBeenCalledWith(KV_RETRY_DELAY_MS);
    expectBetween(put, kvTiming.sleep);
    expect(logs.text()).toContain('kv sync failed');
    expect(logs.text()).toContain(row.id);
    expect(logs.text()).not.toContain('secret.example');
  });

  it('succeeds when the retry succeeds', async () => {
    const { kv, put } = flakyKv(1);
    expect(await syncLinkKv(withLinks(kv), 'aconn.me', 'Ab', linkRow())).toBe(true);
    expect(put).toHaveBeenCalledTimes(2);
  });

  it('reports a delete that fails twice', async () => {
    const { kv, del } = flakyKv(2);
    const logs = captureLogs();
    expect(await removeLinkKv(withLinks(kv), 'aconn.me', 'Ab', 'link-1')).toBe(false);
    expect(del).toHaveBeenCalledTimes(2);
    expect(logs.text()).toContain('kv sync failed');
    expect(logs.text()).toContain('link-1');
  });
});

describe('domain KV sync', () => {
  const key = kvDomainKey('aconn.me');

  it('writes the record with the 14-day TTL', async () => {
    const row = domainRow();
    expect(await syncDomainKv(env, 'aconn.me', row)).toBe(true);
    expect(parseDomainRecord(await env.LINKS.get(key, 'json'))).toEqual(domainRecordFromRow(row));
    const { keys } = await env.LINKS.list({ prefix: key });
    const expected = Math.floor(Date.now() / 1000) + LINK_KV_TTL_SECONDS;
    expect(Math.abs(keys[0]!.expiration! - expected)).toBeLessThanOrEqual(60);
  });

  it('removes the record', async () => {
    await syncDomainKv(env, 'aconn.me', domainRow());
    expect(await removeDomainKv(env, 'aconn.me', 'id')).toBe(true);
    expect(await env.LINKS.get(key)).toBeNull();
  });

  it('deletes the key for an unservable row', async () => {
    await syncDomainKv(env, 'aconn.me', domainRow());
    const logs = captureLogs();
    const row = domainRow({ fallback_kind: 'redirect', fallback_url: 'https://x.test/é' });
    expect(await syncDomainKv(env, 'aconn.me', row)).toBe(false);
    expect(await env.LINKS.get(key)).toBeNull();
    expect(logs.text()).toContain('unservable domain row');
    expect(logs.text()).toContain(row.id);
  });

  it('retries a failed put once, after the spacing delay, then gives up', async () => {
    const { kv, put } = flakyKv(2);
    const logs = captureLogs();
    const row = domainRow({ root_destination: 'https://secret.example/' });
    expect(await syncDomainKv(withLinks(kv), 'aconn.me', row)).toBe(false);
    expect(put).toHaveBeenCalledTimes(2);
    expect(kvTiming.sleep).toHaveBeenCalledWith(KV_RETRY_DELAY_MS);
    expectBetween(put, kvTiming.sleep);
    expect(logs.text()).toContain('kv sync failed');
    expect(logs.text()).toContain(row.id);
    expect(logs.text()).not.toContain('secret.example');
  });

  it('succeeds when the retry succeeds', async () => {
    const { kv, put } = flakyKv(1);
    expect(await syncDomainKv(withLinks(kv), 'aconn.me', domainRow())).toBe(true);
    expect(put).toHaveBeenCalledTimes(2);
  });

  it('reports a delete that fails twice', async () => {
    const { kv, del } = flakyKv(2);
    const logs = captureLogs();
    expect(await removeDomainKv(withLinks(kv), 'aconn.me', 'domain-1')).toBe(false);
    expect(del).toHaveBeenCalledTimes(2);
    expect(logs.text()).toContain('kv sync failed');
    expect(logs.text()).toContain('domain-1');
  });
});

describe('delayed reconcile', () => {
  const now = '2026-12-12T00:00:00.000Z';
  let accountId: string;
  let domainId: string;
  let linkId: string;

  // One account with domain aconn.me and link Ab, removed again after
  // each test so the fixed hostname stays free.
  beforeEach(async () => {
    accountId = crypto.randomUUID();
    domainId = crypto.randomUUID();
    linkId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO account (id, name, created_at, updated_at) VALUES (?, 'reconcile', ?, ?)",
      ).bind(accountId, now, now),
      env.DB.prepare(
        "INSERT INTO domain (id, account_id, hostname, root_destination, created_at, updated_at) VALUES (?, ?, 'aconn.me', 'https://example.com/', ?, ?)",
      ).bind(domainId, accountId, now, now),
      env.DB.prepare(
        "INSERT INTO link (id, domain_id, slug, destination, created_at, updated_at) VALUES (?, ?, 'Ab', 'https://example.com/', ?, ?)",
      ).bind(linkId, domainId, now, now),
    ]);
  });

  afterEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM link WHERE domain_id = ?').bind(domainId),
      env.DB.prepare('DELETE FROM domain WHERE id = ?').bind(domainId),
      env.DB.prepare('DELETE FROM account WHERE id = ?').bind(accountId),
    ]);
  });

  describe('links', () => {
    const key = kvLinkKey('aconn.me', 'Ab');
    const keys = [{ hostname: 'aconn.me', slug: 'Ab' }];

    async function putStale(): Promise<void> {
      const record = linkRecordFromRow(linkRow({ id: linkId }));
      await env.LINKS.put(key, JSON.stringify({ ...record, destination: 'https://stale.test/' }));
    }

    it('rewrites a stale record from D1 after the delay', async () => {
      await putStale();
      // D1 changes during the delay: the reconcile must read it after
      vi.spyOn(kvTiming, 'sleep').mockImplementation(async () => {
        await env.DB.prepare("UPDATE link SET destination = 'https://after.test/' WHERE id = ?")
          .bind(linkId)
          .run();
      });
      await reconcileLinkKv(env, linkId, keys);
      expect(kvTiming.sleep).toHaveBeenCalledWith(KV_RECONCILE_DELAY_MS);
      expect(await env.LINKS.get(key, 'json')).toEqual(
        linkRecordFromRow(linkRow({ id: linkId, destination: 'https://after.test/' })),
      );
    });

    it('removes the key when the row is gone', async () => {
      await env.DB.prepare('DELETE FROM link WHERE id = ?').bind(linkId).run();
      await putStale();
      await reconcileLinkKv(env, linkId, keys);
      expect(await env.LINKS.get(key)).toBeNull();
    });

    it('removes the key when the row is unservable', async () => {
      await env.DB.prepare("UPDATE link SET destination = 'ftp://x.test/' WHERE id = ?")
        .bind(linkId)
        .run();
      await putStale();
      const logs = captureLogs();
      await reconcileLinkKv(env, linkId, keys);
      expect(await env.LINKS.get(key)).toBeNull();
      expect(logs.text()).toContain('unservable link row');
    });

    it('logs and stops when D1 fails', async () => {
      const logs = captureLogs();
      await expect(reconcileLinkKv({ ...env, DB: brokenDb }, linkId, keys)).resolves.toBeUndefined();
      expect(logs.text()).toContain('kv reconcile failed');
      expect(logs.text()).toContain(linkId);
    });
  });

  describe('domains', () => {
    const key = kvDomainKey('aconn.me');

    async function putStale(): Promise<void> {
      const record = domainRecordFromRow(domainRow({ id: domainId }));
      await env.LINKS.put(key, JSON.stringify({ ...record, rootDestination: 'https://stale.test/' }));
    }

    it('rewrites a stale record from D1 after the delay', async () => {
      await putStale();
      // D1 changes during the delay: the reconcile must read it after
      vi.spyOn(kvTiming, 'sleep').mockImplementation(async () => {
        await env.DB.prepare(
          "UPDATE domain SET root_destination = 'https://after.test/' WHERE id = ?",
        )
          .bind(domainId)
          .run();
      });
      await reconcileDomainKv(env, domainId, 'aconn.me');
      expect(kvTiming.sleep).toHaveBeenCalledWith(KV_RECONCILE_DELAY_MS);
      expect(await env.LINKS.get(key, 'json')).toEqual(
        domainRecordFromRow(domainRow({ id: domainId, root_destination: 'https://after.test/' })),
      );
    });

    it('removes the key when the row is gone', async () => {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM link WHERE domain_id = ?').bind(domainId),
        env.DB.prepare('DELETE FROM domain WHERE id = ?').bind(domainId),
      ]);
      await putStale();
      await reconcileDomainKv(env, domainId, 'aconn.me');
      expect(await env.LINKS.get(key)).toBeNull();
    });

    it('removes the key when the row is unservable', async () => {
      // the CHECK keeps fallback_url and fallback_kind together, so an
      // unservable row needs a bad root destination
      await env.DB.prepare("UPDATE domain SET root_destination = 'ftp://x.test/' WHERE id = ?")
        .bind(domainId)
        .run();
      await putStale();
      const logs = captureLogs();
      await reconcileDomainKv(env, domainId, 'aconn.me');
      expect(await env.LINKS.get(key)).toBeNull();
      expect(logs.text()).toContain('unservable domain row');
    });

    it('logs and stops when D1 fails', async () => {
      const logs = captureLogs();
      await expect(
        reconcileDomainKv({ ...env, DB: brokenDb }, domainId, 'aconn.me'),
      ).resolves.toBeUndefined();
      expect(logs.text()).toContain('kv reconcile failed');
      expect(logs.text()).toContain(domainId);
    });
  });

  describe('scheduling', () => {
    function collectingCtx(): { ctx: ServiceContext; promises: Promise<unknown>[] } {
      const promises: Promise<unknown>[] = [];
      const ctx: ServiceContext = {
        env,
        accountId,
        actor: { kind: 'api_token', id: 't' },
        now: new Date(),
        waitUntil: (p) => {
          promises.push(p);
        },
      };
      return { ctx, promises };
    }

    it('hands one link reconcile to waitUntil', async () => {
      const { ctx, promises } = collectingCtx();
      scheduleLinkReconcile(ctx, linkId, [{ hostname: 'aconn.me', slug: 'Ab' }]);
      expect(promises).toHaveLength(1);
      await expect(promises[0]).resolves.toBeUndefined();
      expect(await env.LINKS.get(kvLinkKey('aconn.me', 'Ab'), 'json')).toEqual(
        linkRecordFromRow(linkRow({ id: linkId })),
      );
    });

    it('hands one domain reconcile to waitUntil', async () => {
      const { ctx, promises } = collectingCtx();
      scheduleDomainReconcile(ctx, domainId, 'aconn.me');
      expect(promises).toHaveLength(1);
      await expect(promises[0]).resolves.toBeUndefined();
      expect(await env.LINKS.get(kvDomainKey('aconn.me'), 'json')).toEqual(
        domainRecordFromRow(domainRow({ id: domainId })),
      );
    });
  });
});

describe('sleep', () => {
  it('resolves (the real timer, not the test spy)', async () => {
    await expect(sleep(1)).resolves.toBeUndefined();
  });
});

describe('createApiApp onError', () => {
  it('answers an ApiFailure with its status and code through apiError, logging nothing', async () => {
    const app = createApiApp();
    app.get('/boom', () => {
      throw new ApiFailure(409, 'slug_taken', 'x');
    });
    const logs = captureLogs();
    const res = await app.fetch(new Request('https://example.test/api/boom'), env, apiCtx());
    expect(res.status).toBe(409);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: { code: 'slug_taken', message: 'x' } });
    expect(logs.text()).toBe('');
  });

  it('still answers a plain Error with 500 internal_error', async () => {
    const app = createApiApp();
    app.get('/boom', () => {
      throw new Error('x');
    });
    captureLogs();
    const res = await app.fetch(new Request('https://example.test/api/boom'), env, apiCtx());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: { code: 'internal_error', message: 'Something went wrong.' },
    });
  });
});

describe('serviceContext', () => {
  it('builds the context from the request, with waitUntil on the execution context', async () => {
    const app = createApiApp();
    let ran = false;
    app.get('/ctx', (c) => {
      const ctx = serviceContext(c);
      ctx.waitUntil(
        Promise.resolve().then(() => {
          ran = true;
        }),
      );
      return c.json({
        accountId: ctx.accountId,
        actor: ctx.actor,
        now: ctx.now instanceof Date,
        sameEnv: ctx.env === c.env,
      });
    });
    const execution = apiCtx();
    const res = await app.fetch(new Request('https://example.test/api/ctx'), env, execution);
    await waitOnExecutionContext(execution);
    expect(await res.json()).toEqual({
      accountId: 'a',
      actor: { kind: 'api_token', id: 't' },
      now: true,
      sameEnv: true,
    });
    expect(ran).toBe(true);
  });
});

describe('API test helpers', () => {
  it('freshHost returns a new example.net hostname each time', () => {
    const a = freshHost();
    expect(a).toMatch(/^[0-9a-f]{8}\.example\.net$/);
    expect(freshHost()).not.toBe(a);
  });

  it('callApi reaches the API with a new account token', async () => {
    const { accountId, token, tokenId } = await newAccount();
    const me = await callApi(token, 'GET', '/me');
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ accountId, via: 'api_token' });
    const tokens = await callApi(token, 'GET', '/tokens');
    expect(tokens.body.tokens.map((t: { id: string }) => t.id)).toEqual([tokenId]);
  });

  it('callApi sends a JSON body and reads an empty response as null', async () => {
    const { token } = await newAccount();
    const created = await callApi(token, 'POST', '/tokens', { name: 'second' });
    expect(created.status).toBe(201);
    const revoked = await callApi(token, 'DELETE', `/tokens/${created.body.id}`);
    expect(revoked.status).toBe(204);
    expect(revoked.body).toBeNull();
  });

  it('racingDb commits the race before the batch runs', async () => {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const db = racingDb(async (raw) => {
      await raw
        .prepare("INSERT INTO account (id, name, created_at, updated_at) VALUES (?, 'race', ?, ?)")
        .bind(id, now, now)
        .run();
    });
    const [result] = await db.batch([
      db.prepare('SELECT count(*) AS n FROM account WHERE id = ?').bind(id),
    ]);
    expect(result!.results).toEqual([{ n: 1 }]);
    await env.DB.prepare('DELETE FROM account WHERE id = ?').bind(id).run();
  });

  it('racingDb runs the race on the first batch only', async () => {
    const race = vi.fn(async () => {});
    const db = racingDb(race);
    await db.batch([db.prepare('SELECT 1')]);
    await db.batch([db.prepare('SELECT 1')]);
    expect(race).toHaveBeenCalledTimes(1);
  });
});
