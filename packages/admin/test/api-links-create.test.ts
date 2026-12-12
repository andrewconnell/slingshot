import { env } from 'cloudflare:workers';
import { kvLinkKey, parseLinkRecord } from '@andrewconnell/slingshot-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { changeLogStatement } from '../src/links/change-log';
import { rowFromD1 } from '../src/links/read';
import { pickSlug } from '../src/links/write';
import type { ServiceContext } from '../src/service/context';
import { ApiFailure } from '../src/service/errors';
import {
  callApi,
  createDomainViaApi,
  createLinkViaApi,
  freshHost,
  newAccount,
  racingDb,
} from './helpers/api';
import { captureLogs, mockFetch } from './helpers/fetch-mock';
import { signInWithGitHub } from './helpers/oauth';

const POST = 'https://www.example.com/post';
const PAGE = `<!doctype html><html><head>
<meta property="og:title" content="Post">
<meta property="og:image" content="https://www.example.com/card.png">
</head><body></body></html>`;
const RANDOM_SLUG = /^[2-9a-km-zA-HJ-NP-Z]{7}$/;
const NO_OG = { title: null, description: null, image: null, siteName: null };

let net: ReturnType<typeof mockFetch>;

beforeEach(() => {
  net = mockFetch({
    [`GET ${POST}`]: () =>
      new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
  });
});

async function setup(): Promise<{
  token: string;
  tokenId: string;
  accountId: string;
  host: string;
}> {
  const account = await newAccount();
  const host = await createDomainViaApi(account.token);
  return { ...account, host };
}

async function linkRow(id: string): Promise<Record<string, unknown> | null> {
  return env.DB.prepare('SELECT * FROM link WHERE id = ?').bind(id).first();
}

async function changeLogOf(linkId: string): Promise<Array<Record<string, unknown>>> {
  const { results } = await env.DB.prepare('SELECT * FROM change_log WHERE link_id = ?')
    .bind(linkId)
    .all<Record<string, unknown>>();
  return results;
}

async function count(sql: string, ...values: unknown[]): Promise<number> {
  const row = await env.DB.prepare(sql)
    .bind(...values)
    .first<{ n: number }>();
  return row!.n;
}

async function linksOn(host: string): Promise<number> {
  return count(
    'SELECT count(*) AS n FROM link l JOIN domain d ON d.id = l.domain_id WHERE d.hostname = ?',
    host,
  );
}

function changeLogTotal(): Promise<number> {
  return count('SELECT count(*) AS n FROM change_log');
}

async function domainId(host: string): Promise<string> {
  const row = await env.DB.prepare('SELECT id FROM domain WHERE hostname = ?')
    .bind(host)
    .first<{ id: string }>();
  return row!.id;
}

describe('create and get', () => {
  it('creates a link with a random slug and fetched OpenGraph data', async () => {
    const { token, host } = await setup();
    const res = await callApi(token, 'POST', '/links', { domain: host, destination: POST });
    expect(res.status).toBe(201);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const link = res.body;
    expect(link.slug).toMatch(RANDOM_SLUG);
    expect(link).toMatchObject({
      domain: host,
      shortUrl: `https://${host}/${link.slug}`,
      destination: POST,
      title: null,
      status: 302,
      tags: [],
      utm: { source: null, medium: null, campaign: null, term: null, content: null },
      startsAt: null,
      expiresAt: null,
      expiredDestination: null,
      og: { ...NO_OG, title: 'Post', image: 'https://www.example.com/card.png' },
      ogOverrides: NO_OG,
      ogPassthrough: false,
      health: { status: null, httpStatus: null, checkedAt: null },
      source: 'created',
      shortioId: null,
    });
    expect(link.createdAt).toBe(link.updatedAt);
    expect(net.calls).toHaveLength(1);

    const got = await callApi(token, 'GET', `/links/${link.id}`);
    expect(got.status).toBe(200);
    expect(got.headers.get('Cache-Control')).toBe('no-store');
    expect(got.body).toEqual(link);
  });

  it('writes one change_log row with the API token as actor', async () => {
    const { token, tokenId, host } = await setup();
    const link = await createLinkViaApi(token, { domain: host, destination: POST });
    const rows = await changeLogOf(link.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'create',
      actor_kind: 'api_token',
      actor_id: tokenId,
      batch_id: null,
      before_json: null,
      created_at: link.updatedAt,
    });
    expect(JSON.parse(rows[0]!.after_json as string)).toEqual(link);
  });

  it('records a signed-in identity as the change_log actor', async () => {
    // the sign-in helper's own mockFetch replaces this file's routes
    const { accessToken } = await signInWithGitHub(1001);
    const host = await createDomainViaApi(accessToken);
    const link = await createLinkViaApi(accessToken, {
      domain: host,
      destination: POST,
      openGraph: 'skip',
    });
    const identity = await env.DB.prepare(
      "SELECT id FROM identity WHERE provider = 'github' AND subject = '1001'",
    ).first<{ id: string }>();
    const rows = await changeLogOf(link.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_kind: 'identity', actor_id: identity!.id });
  });

  it('writes the KV record before answering', async () => {
    const { token, host } = await setup();
    const link = await createLinkViaApi(token, { domain: host, destination: POST });
    expect(await env.LINKS.get(kvLinkKey(host, link.slug), 'json')).toEqual({
      v: 1,
      id: link.id,
      destination: POST,
      status: 302,
      ogPassthrough: false,
      createdAt: link.createdAt,
      og: { title: 'Post', image: 'https://www.example.com/card.png' },
    });
  });

  it('lets an OpenGraph override win in KV but keeps the fetched value', async () => {
    const { token, host } = await setup();
    const link = await createLinkViaApi(token, {
      domain: host,
      destination: POST,
      ogOverrides: { title: 'Mine' },
    });
    expect(link.og.title).toBe('Post');
    expect(link.ogOverrides).toEqual({ ...NO_OG, title: 'Mine' });
    const record = (await env.LINKS.get(kvLinkKey(host, link.slug), 'json')) as {
      og: { title: string };
    };
    expect(record.og.title).toBe('Mine');
  });

  it('echoes every field of a full create', async () => {
    const { token, accountId, host } = await setup();
    const startsAt = '2030-01-01T00:00:00+01:00';
    const expiresAt = '2030-01-01T01:00:00+01:00';
    const res = await callApi(token, 'POST', '/links', {
      domain: host,
      destination: POST,
      slug: '7YpFM7',
      title: 'Hello',
      status: 301,
      tags: ['b', 'a', 'a'],
      utm: { source: 'x' },
      startsAt,
      expiresAt,
      expiredDestination: 'https://www.example.com/gone',
      ogPassthrough: true,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      slug: '7YpFM7',
      shortUrl: `https://${host}/7YpFM7`,
      title: 'Hello',
      status: 301,
      tags: ['a', 'b'],
      utm: { source: 'x', medium: null, campaign: null, term: null, content: null },
      startsAt: new Date(startsAt).toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
      expiredDestination: 'https://www.example.com/gone',
      ogPassthrough: true,
    });
    const { results } = await env.DB.prepare(
      'SELECT name FROM tag WHERE account_id = ? ORDER BY name',
    )
      .bind(accountId)
      .all<{ name: string }>();
    expect(results.map((r) => r.name)).toEqual(['a', 'b']);
    const got = await callApi(token, 'GET', `/links/${res.body.id}`);
    expect(got.body).toEqual(res.body);
  });

  it('keeps slugs that differ only by case apart', async () => {
    const { token, host } = await setup();
    const other = await createDomainViaApi(token);
    const body = { domain: host, destination: POST, openGraph: 'skip' };
    expect((await callApi(token, 'POST', '/links', { ...body, slug: 'Ab' })).status).toBe(201);
    expect((await callApi(token, 'POST', '/links', { ...body, slug: 'ab' })).status).toBe(201);
    const again = await callApi(token, 'POST', '/links', { ...body, slug: 'Ab' });
    expect(again.status).toBe(409);
    expect(again.body.error).toEqual({
      code: 'slug_taken',
      message: `Ab is already a link on ${host}.`,
    });
    const elsewhere = await callApi(token, 'POST', '/links', {
      ...body,
      domain: other,
      slug: 'Ab',
    });
    expect(elsewhere.status).toBe(201);
  });
});

describe('refusals', () => {
  it('refuses bad requests and stores nothing', async () => {
    const { token, host } = await setup();
    const base = { domain: host, destination: POST, openGraph: 'skip' };
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ destination: POST }, 400, 'domain_required'],
      [{ ...base, domain: freshHost() }, 400, 'unknown_domain'],
      [{ ...base, slug: '.x' }, 400, 'invalid_slug'],
      [{ ...base, slug: 'a+b' }, 400, 'invalid_slug'],
      [{ ...base, slug: 'a'.repeat(129) }, 400, 'invalid_slug'],
      [{ ...base, slug: '' }, 400, 'invalid_slug'],
      [
        { ...base, startsAt: '2030-01-02T00:00:00Z', expiresAt: '2030-01-01T00:00:00Z' },
        400,
        'invalid_schedule',
      ],
      [
        { ...base, startsAt: '2030-01-01T00:00:00Z', expiresAt: '2030-01-01T01:00:00+01:00' },
        400,
        'invalid_schedule',
      ],
      [{ ...base, expiredDestination: 'https://www.example.com/gone' }, 400, 'invalid_schedule'],
      [
        { ...base, slug: '7YpFM7', destination: `https://${host}/7YpFM7/` },
        400,
        'destination_loops',
      ],
      [{ ...base, slug: '7YpFM7', destination: `http://${host}/7YpFM7` }, 400, 'destination_loops'],
      [
        {
          ...base,
          slug: '7YpFM7',
          destination: `https://${host.toUpperCase()}/7YpFM7?utm_source=x`,
        },
        400,
        'destination_loops',
      ],
      [
        { ...base, slug: '7YpFM7', destination: `https://${host}:443/7YpFM7#f` },
        400,
        'destination_loops',
      ],
      // the redirect Worker decodes the slug segment and strips a
      // trailing dot from the host, so these are the same short URL
      [
        { ...base, slug: '7YpFM7', destination: `https://${host}/%37YpFM7` },
        400,
        'destination_loops',
      ],
      [
        { ...base, slug: '7YpFM7', destination: `https://${host}./7YpFM7` },
        400,
        'destination_loops',
      ],
      // after expiry the Worker redirects to expiredDestination
      [
        {
          ...base,
          slug: '7YpFM7',
          expiresAt: '2030-01-01T00:00:00Z',
          expiredDestination: `https://${host}/7YpFM7`,
        },
        400,
        'destination_loops',
      ],
      [{ ...base, destination: 'javascript:alert(1)' }, 400, 'invalid_request'],
      [{ ...base, shortioId: 'lnk_x' }, 400, 'invalid_request'],
      [{ ...base, createdAt: '2020-01-02T03:04:05Z' }, 400, 'invalid_request'],
      [{ ...base, unknown: 1 }, 400, 'invalid_request'],
    ];
    const logsBefore = await changeLogTotal();
    for (const [body, status, code] of cases) {
      const res = await callApi(token, 'POST', '/links', body);
      const got = { body, status: res.status, code: res.body.error.code };
      expect(got).toEqual({ body, status, code });
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
    expect(await linksOn(host)).toBe(0);
    expect(await changeLogTotal()).toBe(logsBefore);
  });

  it('does not count the preview or QR page as a loop', async () => {
    const { token, host } = await setup();
    const res = await callApi(token, 'POST', '/links', {
      domain: host,
      slug: '7YpFM7',
      destination: `https://${host}/7YpFM7+`,
      expiresAt: '2030-01-01T00:00:00Z',
      expiredDestination: `https://${host}/7YpFM7+qr`,
      openGraph: 'skip',
    });
    expect(res.status).toBe(201);
  });

  it('answers slug_taken when the slug is taken after the check, and logs nothing', async () => {
    const { token, host } = await setup();
    const id = await domainId(host);
    const db = racingDb(async (raw) => {
      const now = new Date().toISOString();
      await raw
        .prepare(
          "INSERT INTO link (id, domain_id, slug, destination, created_at, updated_at) VALUES (?, ?, 'race1', 'https://example.com/', ?, ?)",
        )
        .bind(crypto.randomUUID(), id, now, now)
        .run();
    });
    const logsBefore = await changeLogTotal();
    const res = await callApi(
      token,
      'POST',
      '/links',
      { domain: host, destination: POST, slug: 'race1', openGraph: 'skip' },
      { DB: db },
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('slug_taken');
    expect(await linksOn(host)).toBe(1);
    expect(await changeLogTotal()).toBe(logsBefore);
  });

  it('answers unknown_domain when the domain is deleted after the lookup', async () => {
    const { token, host } = await setup();
    const db = racingDb(async (raw) => {
      await raw.prepare('DELETE FROM domain WHERE hostname = ?').bind(host).run();
    });
    const logsBefore = await changeLogTotal();
    const res = await callApi(
      token,
      'POST',
      '/links',
      { domain: host, destination: POST, slug: 'fk1', openGraph: 'skip' },
      { DB: db },
    );
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('unknown_domain');
    expect(await changeLogTotal()).toBe(logsBefore);
  });
});

describe('import', () => {
  it('keeps the short.io id and creation date and skips OpenGraph', async () => {
    const { token, host } = await setup();
    const shortioId = `lnk_${crypto.randomUUID()}`;
    const body = {
      domain: host,
      destination: POST,
      source: 'shortio-import',
      shortioId,
      createdAt: '2020-01-02T03:04:05+02:00',
      openGraph: 'skip',
    };
    const link = await createLinkViaApi(token, body);
    expect(link).toMatchObject({
      source: 'shortio-import',
      shortioId,
      createdAt: '2020-01-02T01:04:05.000Z',
      og: NO_OG,
    });
    expect(link.updatedAt).not.toBe(link.createdAt);
    expect((await linkRow(link.id))!.created_at).toBe('2020-01-02T01:04:05.000Z');
    expect(net.calls).toHaveLength(0);

    const logsBefore = await changeLogTotal();
    const again = await callApi(token, 'POST', '/links', body);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('shortio_id_taken');
    expect(await linksOn(host)).toBe(1);
    expect(await changeLogTotal()).toBe(logsBefore);
  });

  it('defaults the creation date to now', async () => {
    const { token, host } = await setup();
    const link = await createLinkViaApi(token, {
      domain: host,
      destination: POST,
      source: 'shortio-import',
      shortioId: `lnk_${crypto.randomUUID()}`,
      openGraph: 'skip',
    });
    expect(Math.abs(Date.parse(link.createdAt) - Date.now())).toBeLessThan(5000);
  });

  it('refuses a creation date past the year 9999 in UTC', async () => {
    const { token, host } = await setup();
    const res = await callApi(token, 'POST', '/links', {
      domain: host,
      destination: POST,
      source: 'shortio-import',
      shortioId: `lnk_${crypto.randomUUID()}`,
      createdAt: '9999-12-31T23:00:00-05:00',
      openGraph: 'skip',
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_request');
  });
});

describe('destinations', () => {
  it('stores a non-ASCII destination as its href', async () => {
    const { token, host } = await setup();
    const link = await createLinkViaApi(token, {
      domain: host,
      destination: 'https://www.example.com/café?q=ä',
      openGraph: 'skip',
    });
    const href = 'https://www.example.com/caf%C3%A9?q=%C3%A4';
    expect(link.destination).toBe(href);
    expect((await linkRow(link.id))!.destination).toBe(href);
    const record = parseLinkRecord(await env.LINKS.get(kvLinkKey(host, link.slug), 'json'));
    expect(record?.destination).toBe(href);
  });

  it('creates a link to a private destination without fetching it', async () => {
    const { token, host } = await setup();
    captureLogs();
    const link = await createLinkViaApi(token, {
      domain: host,
      destination: 'http://169.254.169.254/latest/meta-data',
    });
    expect(link.og).toEqual(NO_OG);
    expect(net.calls).toHaveLength(0);
    expect(net.unmatched).toHaveLength(0);
  });

  it('creates the link when the OpenGraph fetch fails', async () => {
    const { token, host } = await setup();
    captureLogs();
    const link = await createLinkViaApi(token, {
      domain: host,
      destination: 'https://www.example.com/missing',
    });
    expect(link.og).toEqual(NO_OG);
    expect(net.unmatched).toEqual(['GET https://www.example.com/missing']);
  });

  it('answers 201 when KV is down, and logs it', async () => {
    const { token, host } = await setup();
    const failing = {
      put: async () => {
        throw new Error('kv down');
      },
    } as unknown as KVNamespace;
    const logs = captureLogs();
    const res = await callApi(
      token,
      'POST',
      '/links',
      { domain: host, destination: POST, openGraph: 'skip' },
      { LINKS: failing },
    );
    expect(res.status).toBe(201);
    expect(await linkRow(res.body.id)).not.toBeNull();
    expect(logs.text()).toContain('kv sync failed');
  });
});

describe('other account', () => {
  it('hides links and domains of another account', async () => {
    const mine = await setup();
    const theirs = await setup();
    const link = await createLinkViaApi(theirs.token, {
      domain: theirs.host,
      destination: POST,
      openGraph: 'skip',
    });
    const got = await callApi(mine.token, 'GET', `/links/${link.id}`);
    expect(got.status).toBe(404);
    expect(got.body.error).toEqual({ code: 'not_found', message: 'No such link.' });

    const res = await callApi(mine.token, 'POST', '/links', {
      domain: theirs.host,
      destination: POST,
      openGraph: 'skip',
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('unknown_domain');
    expect(await linksOn(theirs.host)).toBe(1);
  });

  it('refuses a link id that is not a UUID', async () => {
    const { token } = await setup();
    const res = await callApi(token, 'GET', '/links/nope');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_request');
  });
});

describe('rowFromD1', () => {
  const valid = {
    id: 'l1',
    domain_id: 'd1',
    hostname: 'x.example.net',
    slug: 'ab',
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
    health_status: null,
    health_http_status: null,
    health_checked_at: null,
    source: 'created',
    shortio_id: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    tags_json: '["b","a"]',
  };

  it('keeps the tags in the order D1 gave them', () => {
    const { tags_json: _, ...rest } = valid;
    expect(rowFromD1(valid)).toEqual({ ...rest, tags: ['b', 'a'] });
  });

  it.each([
    ['a null row', null],
    ['a wrong column type', { ...valid, slug: 1 }],
    ['a wrong nullable column type', { ...valid, health_http_status: '200' }],
    ['tags that are not strings', { ...valid, tags_json: '[1]' }],
    ['tags that are not an array', { ...valid, tags_json: '{}' }],
    ['tags that are not JSON', { ...valid, tags_json: 'nope' }],
  ])('refuses %s', (_, raw) => {
    expect(() => rowFromD1(raw)).toThrow('link row has an unexpected shape');
  });
});

describe('pickSlug', () => {
  it('gives up after 5 random slugs that are all taken', async () => {
    const first = vi.fn(async () => ({ 1: 1 }));
    const stub = { prepare: () => ({ bind: () => ({ first }) }) } as unknown as D1Database;
    const ctx: ServiceContext = {
      env: { ...env, DB: stub },
      accountId: 'a',
      actor: { kind: 'api_token', id: 't' },
      now: new Date(),
      waitUntil: () => {},
    };
    const err = await pickSlug(ctx, { id: 'd', hostname: 'x.example.net' }, undefined, null).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiFailure);
    expect((err as ApiFailure).code).toBe('slug_taken');
    expect(first).toHaveBeenCalledTimes(5);
  });
});

describe('changeLogStatement', () => {
  it('records before and after JSON, and nothing when the guard does not hold', async () => {
    const { token, host } = await setup();
    const link = await createLinkViaApi(token, {
      domain: host,
      destination: POST,
      openGraph: 'skip',
    });
    const actor = { kind: 'api_token' as const, id: 't' };
    const at = new Date().toISOString();
    await env.DB.batch([
      changeLogStatement(env.DB, {
        id: crypto.randomUUID(),
        linkId: link.id,
        actor,
        action: 'delete',
        before: link,
        after: null,
        at,
        guardUpdatedAt: link.updatedAt,
      }),
      changeLogStatement(env.DB, {
        id: crypto.randomUUID(),
        linkId: link.id,
        actor,
        action: 'update',
        before: link,
        after: link,
        at,
        guardUpdatedAt: '1999-01-01T00:00:00.000Z',
      }),
    ]);
    const rows = (await changeLogOf(link.id)).filter((r) => r.action !== 'create');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'delete', after_json: null, created_at: at });
    expect(JSON.parse(rows[0]!.before_json as string)).toEqual(link);
  });
});
