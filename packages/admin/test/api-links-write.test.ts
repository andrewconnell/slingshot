import { env } from 'cloudflare:workers';
import { kvLinkKey, parseLinkRecord } from '@andrewconnell/slingshot-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { updateLink } from '../src/links/write';
import type { ServiceContext } from '../src/service/context';
import { ApiFailure } from '../src/service/errors';
import { KV_RECONCILE_DELAY_MS, kvTiming } from '../src/service/kv-sync';
import {
  callApi,
  createDomainViaApi,
  createLinkViaApi,
  newAccount,
  racingDb,
} from './helpers/api';
import { setHealth } from './helpers/clicks';
import { captureLogs, mockFetch } from './helpers/fetch-mock';

const OLD = 'https://www.example.com/old';
const NEW = 'https://www.example.com/new';
const NO_OG = { title: null, description: null, image: null, siteName: null };
const CONFLICT = 'The link changed while you were editing it. Fetch it and try again.';

function page(title: string): string {
  return `<!doctype html><html><head><meta property="og:title" content="${title}"></head></html>`;
}

function html(title: string): () => Response {
  return () => new Response(page(title), { headers: { 'Content-Type': 'text/html' } });
}

let net: ReturnType<typeof mockFetch>;

beforeEach(() => {
  net = mockFetch({ [`GET ${NEW}`]: html('New'), [`GET ${OLD}`]: html('Old') });
});

async function setup(): Promise<{ token: string; host: string }> {
  const { token } = await newAccount();
  const host = await createDomainViaApi(token);
  return { token, host };
}

// A link on host, without the OpenGraph fetch unless extra asks for it.
async function newLink(
  token: string,
  host: string,
  extra: Record<string, unknown> = {},
  // reason: tests read arbitrary JSON
): Promise<any> {
  return createLinkViaApi(token, { domain: host, destination: OLD, openGraph: 'skip', ...extra });
}

// reason: tests read arbitrary JSON
async function kvRecord(host: string, slug: string): Promise<any> {
  return env.LINKS.get(kvLinkKey(host, slug), 'json');
}

async function changeLogOf(
  linkId: string,
  action: string,
): Promise<Array<Record<string, unknown>>> {
  const { results } = await env.DB.prepare(
    'SELECT * FROM change_log WHERE link_id = ? AND action = ?',
  )
    .bind(linkId, action)
    .all<Record<string, unknown>>();
  return results;
}

async function count(sql: string, ...values: unknown[]): Promise<number> {
  const row = await env.DB.prepare(sql)
    .bind(...values)
    .first<{ n: number }>();
  return row!.n;
}

async function domainIdOf(host: string): Promise<string> {
  const row = await env.DB.prepare('SELECT id FROM domain WHERE hostname = ?')
    .bind(host)
    .first<{ id: string }>();
  return row!.id;
}

async function get(token: string, id: string) {
  return (await callApi(token, 'GET', `/links/${id}`)).body;
}

describe('PATCH /links/{id}', () => {
  it('changes some fields, merges utm per key, and logs before and after', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host, {
      title: 'T1',
      tags: ['a'],
      utm: { source: 's' },
    });
    const before = await get(token, link.id);
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, {
      title: 'T2',
      tags: ['x'],
      utm: { medium: 'm' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body).toMatchObject({
      title: 'T2',
      tags: ['x'],
      utm: { source: 's', medium: 'm', campaign: null, term: null, content: null },
    });
    expect(res.body.updatedAt > before.updatedAt).toBe(true);
    const after = await get(token, link.id);
    expect(after).toEqual(res.body);

    const rows = await changeLogOf(link.id, 'update');
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!.before_json as string)).toEqual(before);
    expect(JSON.parse(rows[0]!.after_json as string)).toEqual(after);

    const record = parseLinkRecord(await kvRecord(host, link.slug));
    expect(record).toMatchObject({ title: 'T2', utm: { source: 's', medium: 'm' } });
  });

  it('changes every field and clears nullable ones with null', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host, { title: 'T1', utm: { source: 's', term: 't' } });
    const full = await callApi(token, 'PATCH', `/links/${link.id}`, {
      destination: NEW,
      title: 'Full',
      status: 301,
      tags: ['b', 'a'],
      utm: { source: 'S', medium: 'M', campaign: 'C', term: null, content: 'X' },
      startsAt: '2030-01-01T00:00:00+01:00',
      expiresAt: '2030-02-01T00:00:00Z',
      expiredDestination: 'https://www.example.com/gone',
      ogOverrides: {
        title: 'OT',
        description: 'OD',
        image: 'https://www.example.com/i.png',
        siteName: 'OS',
      },
      ogPassthrough: true,
      openGraph: 'skip',
    });
    expect(full.status).toBe(200);
    expect(full.body).toMatchObject({
      destination: NEW,
      title: 'Full',
      status: 301,
      tags: ['a', 'b'],
      utm: { source: 'S', medium: 'M', campaign: 'C', term: null, content: 'X' },
      startsAt: '2029-12-31T23:00:00.000Z',
      expiresAt: '2030-02-01T00:00:00.000Z',
      expiredDestination: 'https://www.example.com/gone',
      og: NO_OG,
      ogOverrides: {
        title: 'OT',
        description: 'OD',
        image: 'https://www.example.com/i.png',
        siteName: 'OS',
      },
      ogPassthrough: true,
    });
    expect(net.calls).toHaveLength(0);

    const cleared = await callApi(token, 'PATCH', `/links/${link.id}`, {
      title: null,
      startsAt: null,
      expiresAt: null,
      expiredDestination: null,
      ogPassthrough: false,
      tags: [],
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({
      title: null,
      startsAt: null,
      expiresAt: null,
      expiredDestination: null,
      ogPassthrough: false,
      tags: [],
    });
    expect(await count('SELECT count(*) AS n FROM link_tag WHERE link_id = ?', link.id)).toBe(0);
  });

  it('refetches OpenGraph data when the destination changes', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host);
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, { destination: NEW });
    expect(res.status).toBe(200);
    expect(res.body.og).toEqual({ ...NO_OG, title: 'New' });
    expect(net.calls.map((r) => r.url)).toEqual([NEW]);
    expect(parseLinkRecord(await kvRecord(host, link.slug))).toMatchObject({
      destination: NEW,
      og: { title: 'New' },
    });
  });

  it('clears the fetched values and keeps the overrides with openGraph skip', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host, {
      openGraph: 'fetch',
      ogOverrides: { description: 'Mine' },
    });
    expect(link.og.title).toBe('Old');
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, {
      destination: NEW,
      openGraph: 'skip',
    });
    expect(res.status).toBe(200);
    expect(res.body.og).toEqual(NO_OG);
    expect(res.body.ogOverrides).toEqual({ ...NO_OG, description: 'Mine' });
    expect(net.calls).toHaveLength(1);
  });

  it('refetches on openGraph refresh alone, and never for other fields', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host);
    const refreshed = await callApi(token, 'PATCH', `/links/${link.id}`, {
      openGraph: 'refresh',
    });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.og.title).toBe('Old');
    expect(net.calls).toHaveLength(1);

    const titled = await callApi(token, 'PATCH', `/links/${link.id}`, { title: 'T3' });
    expect(titled.status).toBe(200);
    expect(titled.body.og.title).toBe('Old');
    expect(net.calls).toHaveLength(1);
  });

  it('updates the link when the OpenGraph fetch fails', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host);
    captureLogs();
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, {
      destination: 'https://www.example.com/missing',
    });
    expect(res.status).toBe(200);
    expect(res.body.destination).toBe('https://www.example.com/missing');
    expect(res.body.og).toEqual(NO_OG);
  });

  it('keeps the stored OpenGraph values when a refresh of the same destination fails', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host, { openGraph: 'fetch' });
    expect(link.og.title).toBe('Old');
    mockFetch({ [`GET ${OLD}`]: () => new Response('gone', { status: 500 }) });
    captureLogs();
    const refreshed = await callApi(token, 'PATCH', `/links/${link.id}`, {
      openGraph: 'refresh',
    });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body).toEqual(link);
    expect(await changeLogOf(link.id, 'update')).toHaveLength(0);

    const titled = await callApi(token, 'PATCH', `/links/${link.id}`, {
      title: 'T2',
      openGraph: 'refresh',
    });
    expect(titled.status).toBe(200);
    expect(titled.body.title).toBe('T2');
    expect(titled.body.og).toEqual({ ...NO_OG, title: 'Old' });
    expect(await get(token, link.id)).toEqual(titled.body);
    expect(parseLinkRecord(await kvRecord(host, link.slug))).toMatchObject({
      title: 'T2',
      og: { title: 'Old' },
    });
  });

  it('stores empty OpenGraph values when the fetch for a new destination fails', async () => {
    const { token, host } = await setup();
    captureLogs();
    for (const openGraph of ['auto', 'refresh'] as const) {
      const link = await newLink(token, host, { openGraph: 'fetch' });
      expect(link.og.title).toBe('Old');
      const res = await callApi(token, 'PATCH', `/links/${link.id}`, {
        destination: 'https://www.example.com/missing',
        openGraph,
      });
      expect(res.status).toBe(200);
      expect(res.body.og).toEqual(NO_OG);
      expect((await get(token, link.id)).og).toEqual(NO_OG);
    }
  });

  it('merges ogOverrides per key, and null clears one', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host);
    await callApi(token, 'PATCH', `/links/${link.id}`, { ogOverrides: { title: 'X' } });
    const both = await callApi(token, 'PATCH', `/links/${link.id}`, {
      ogOverrides: { description: 'Y' },
    });
    expect(both.body.ogOverrides).toEqual({ ...NO_OG, title: 'X', description: 'Y' });
    const cleared = await callApi(token, 'PATCH', `/links/${link.id}`, {
      ogOverrides: { title: null },
    });
    expect(cleared.body.ogOverrides).toEqual({ ...NO_OG, description: 'Y' });
  });

  it('writes nothing for a PATCH equal to the current values', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host, { title: 'Same', tags: ['a', 'b'] });
    const kvBefore = await kvRecord(host, link.slug);
    await env.LINKS.delete(kvLinkKey(host, link.slug));
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, {
      title: 'Same',
      tags: ['b', 'a'],
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(link);
    expect(await changeLogOf(link.id, 'update')).toHaveLength(0);
    // no KV write either
    expect(kvBefore).not.toBeNull();
    expect(await kvRecord(host, link.slug)).toBeNull();
  });
});

describe('moving a link', () => {
  // The old and new KV values as the write left them, before the
  // delayed reconcile could repair anything.
  function kvAtReconcile(oldKey: [string, string], newKey: [string, string]) {
    const seen: unknown[] = [];
    vi.spyOn(kvTiming, 'sleep').mockImplementation(async (ms) => {
      if (ms === KV_RECONCILE_DELAY_MS) {
        seen.push(await kvRecord(...oldKey), await kvRecord(...newKey));
      }
    });
    return seen;
  }

  it('moves the KV record with a slug change', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host);
    const seen = kvAtReconcile([host, link.slug], [host, 'NewSlug']);
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, { slug: 'NewSlug' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ slug: 'NewSlug', shortUrl: `https://${host}/NewSlug` });
    expect(seen).toEqual([null, expect.objectContaining({ id: link.id })]);
    expect(parseLinkRecord(await kvRecord(host, 'NewSlug'))).toMatchObject({ id: link.id });
    expect(await kvRecord(host, link.slug)).toBeNull();
  });

  it('moves the KV record with a domain change', async () => {
    const { token, host } = await setup();
    const other = await createDomainViaApi(token);
    const link = await newLink(token, host);
    const seen = kvAtReconcile([host, link.slug], [other, link.slug]);
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, {
      domain: other.toUpperCase(),
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ domain: other, slug: link.slug });
    expect(seen).toEqual([null, expect.objectContaining({ id: link.id })]);
    expect(parseLinkRecord(await kvRecord(other, link.slug))).toMatchObject({ id: link.id });
    expect(await kvRecord(host, link.slug)).toBeNull();
  });

  it('does not move a link whose slug changes only to itself', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host);
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, {
      domain: host,
      slug: link.slug,
      title: 'Kept',
    });
    expect(res.status).toBe(200);
    expect(parseLinkRecord(await kvRecord(host, link.slug))).toMatchObject({ title: 'Kept' });
  });
});

describe('late write-back (Decision 20)', () => {
  // The redirect Worker's stale put lands after the admin's KV write,
  // just before the delayed reconcile reads D1.
  function replayAtReconcile(key: string, value: unknown) {
    vi.spyOn(kvTiming, 'sleep').mockImplementation(async (ms) => {
      if (ms === KV_RECONCILE_DELAY_MS) {
        await env.LINKS.put(key, JSON.stringify(value));
      }
    });
  }

  it('an edit ends with the new record', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host);
    const key = kvLinkKey(host, link.slug);
    replayAtReconcile(key, await kvRecord(host, link.slug));
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, {
      destination: NEW,
    });
    expect(res.status).toBe(200);
    expect(kvTiming.sleep).toHaveBeenCalledWith(KV_RECONCILE_DELAY_MS);
    expect(parseLinkRecord(await kvRecord(host, link.slug))).toMatchObject({ destination: NEW });
  });

  it('a delete ends with no record', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host);
    replayAtReconcile(kvLinkKey(host, link.slug), await kvRecord(host, link.slug));
    const res = await callApi(token, 'DELETE', `/links/${link.id}`);
    expect(res.status).toBe(204);
    expect(kvTiming.sleep).toHaveBeenCalledWith(KV_RECONCILE_DELAY_MS);
    expect(await kvRecord(host, link.slug)).toBeNull();
  });

  it('a slug change ends with the old key gone and the new key set', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host);
    replayAtReconcile(kvLinkKey(host, link.slug), await kvRecord(host, link.slug));
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, { slug: 'Moved' });
    expect(res.status).toBe(200);
    expect(kvTiming.sleep).toHaveBeenCalledWith(KV_RECONCILE_DELAY_MS);
    expect(await kvRecord(host, link.slug)).toBeNull();
    expect(parseLinkRecord(await kvRecord(host, 'Moved'))).toMatchObject({ id: link.id });
  });
});

describe('PATCH refusals', () => {
  it('refuses a slug taken on the target domain and changes nothing', async () => {
    const { token, host } = await setup();
    const other = await createDomainViaApi(token);
    await newLink(token, host, { slug: 'taken' });
    await newLink(token, other, { slug: 'there' });
    const link = await newLink(token, host);
    const before = await get(token, link.id);
    const onHost = await callApi(token, 'PATCH', `/links/${link.id}`, { slug: 'taken' });
    expect(onHost.status).toBe(409);
    expect(onHost.body.error.code).toBe('slug_taken');
    const onOther = await callApi(token, 'PATCH', `/links/${link.id}`, {
      domain: other,
      slug: 'there',
    });
    expect(onOther.status).toBe(409);
    expect(onOther.body.error.code).toBe('slug_taken');
    expect(await get(token, link.id)).toEqual(before);
    expect(await changeLogOf(link.id, 'update')).toHaveLength(0);
  });

  it('answers slug_taken when the slug is taken after the check', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host);
    const before = await get(token, link.id);
    const domainId = await domainIdOf(host);
    const db = racingDb(async (raw) => {
      const now = new Date().toISOString();
      await raw
        .prepare(
          "INSERT INTO link (id, domain_id, slug, destination, created_at, updated_at) VALUES (?, ?, 'race2', 'https://example.com/', ?, ?)",
        )
        .bind(crypto.randomUUID(), domainId, now, now)
        .run();
    });
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, { slug: 'race2' }, { DB: db });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('slug_taken');
    expect(await get(token, link.id)).toEqual(before);
    expect(await changeLogOf(link.id, 'update')).toHaveLength(0);
  });

  it('answers unknown_domain when the target domain is deleted after the lookup', async () => {
    const { token, host } = await setup();
    const other = await createDomainViaApi(token);
    const link = await newLink(token, host);
    const before = await get(token, link.id);
    const db = racingDb(async (raw) => {
      await raw.prepare('DELETE FROM domain WHERE hostname = ?').bind(other).run();
    });
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, { domain: other }, { DB: db });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('unknown_domain');
    expect(await get(token, link.id)).toEqual(before);
    expect(await changeLogOf(link.id, 'update')).toHaveLength(0);
  });

  it('refuses bad changes', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host, {
      startsAt: '2030-01-01T00:00:00Z',
      expiresAt: '2030-02-01T00:00:00Z',
    });
    const before = await get(token, link.id);
    const cases: Array<[unknown, string, string?]> = [
      [{ domain: 'unknown.example.net' }, 'unknown_domain'],
      [{ domain: 'not a host' }, 'unknown_domain'],
      [{ slug: '.x' }, 'invalid_slug'],
      [{ expiresAt: '2029-12-31T00:00:00Z' }, 'invalid_schedule'],
      [{ expiresAt: null, expiredDestination: NEW }, 'invalid_schedule'],
      [{ destination: `https://${host}/${link.slug}` }, 'destination_loops'],
      [{}, 'invalid_request', 'Send at least one field to change.'],
      [{ shortioId: 'x' }, 'invalid_request'],
      [{ source: 'shortio-import' }, 'invalid_request'],
      [{ template: null }, 'invalid_request'],
      [{ openGraph: 'fetch' }, 'invalid_request'],
    ];
    for (const [body, code, message] of cases) {
      const res = await callApi(token, 'PATCH', `/links/${link.id}`, body);
      expect([JSON.stringify(body), res.status, res.body.error.code]).toEqual([
        JSON.stringify(body),
        400,
        code,
      ]);
      if (message !== undefined) {
        expect(res.body.error.message).toBe(message);
      }
    }
    expect(await get(token, link.id)).toEqual(before);
    expect(await changeLogOf(link.id, 'update')).toHaveLength(0);
  });

  it('checks loops against the final domain and slug, for both destinations', async () => {
    const { token, host } = await setup();
    const other = await createDomainViaApi(token);
    const link = await newLink(token, host, {
      destination: `https://${other}/x`,
      expiresAt: '2030-02-01T00:00:00Z',
      expiredDestination: `https://${host}/gone`,
    });
    const cases: Array<[unknown, string]> = [
      [{ domain: other, slug: 'x' }, 'The destination is this short link itself.'],
      [{ slug: 'gone' }, 'The expiredDestination is this short link itself.'],
      [
        { expiredDestination: `https://${host}/${link.slug}/` },
        'The expiredDestination is this short link itself.',
      ],
    ];
    for (const [body, message] of cases) {
      const res = await callApi(token, 'PATCH', `/links/${link.id}`, body);
      expect(res.status).toBe(400);
      expect(res.body.error).toEqual({ code: 'destination_loops', message });
    }
  });

  it('answers 404 for an unknown link or another account link', async () => {
    const { token, host } = await setup();
    const theirs = await setup();
    const link = await newLink(theirs.token, theirs.host);
    for (const id of [crypto.randomUUID(), link.id]) {
      const res = await callApi(token, 'PATCH', `/links/${id}`, { title: 'mine' });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
    }
    // nor can a link move onto another account's domain
    const mine = await newLink(token, host);
    const res = await callApi(token, 'PATCH', `/links/${mine.id}`, { domain: theirs.host });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('unknown_domain');
    expect((await get(theirs.token, link.id)).title).toBeNull();
  });
});

describe('conflict (Decision 10)', () => {
  // A concurrent edit lands between the service's read and its write.
  const concurrentEdit = (id: string) =>
    racingDb(async (db) => {
      await db
        .prepare("UPDATE link SET updated_at = '2099-01-01T00:00:00.000Z' WHERE id = ?")
        .bind(id)
        .run();
    });

  it('refuses an edit and writes nothing', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host, { title: 'T1', tags: ['kept'] });
    const res = await callApi(
      token,
      'PATCH',
      `/links/${link.id}`,
      { title: 'lost', tags: ['brand-new'] },
      { DB: concurrentEdit(link.id) },
    );
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: 'conflict', message: CONFLICT });
    expect(await get(token, link.id)).toMatchObject({ title: 'T1', tags: ['kept'] });
    expect(await changeLogOf(link.id, 'update')).toHaveLength(0);
    expect(await count("SELECT count(*) AS n FROM tag WHERE name = 'brand-new'")).toBe(0);
  });

  it('lets only one of two edits with the same new updated_at write anything', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host, { title: 'T1', tags: ['kept'] });
    // a stored updated_at ahead of the clock, so both writers compute
    // the same new value (old + 1 ms)
    await env.DB.prepare("UPDATE link SET updated_at = '2098-01-01T00:00:00.000Z' WHERE id = ?")
      .bind(link.id)
      .run();
    const loserTag = `b-${crypto.randomUUID().slice(0, 8)}`;
    let winner: Awaited<ReturnType<typeof callApi>> | undefined;
    // the winner commits between the loser's read and its write
    const db = racingDb(async () => {
      winner = await callApi(token, 'PATCH', `/links/${link.id}`, {
        title: 'A',
        tags: ['a-tag'],
      });
    });
    const loser = await callApi(
      token,
      'PATCH',
      `/links/${link.id}`,
      { title: 'B', tags: [loserTag] },
      { DB: db },
    );
    expect(winner!.status).toBe(200);
    expect(winner!.body.updatedAt).toBe('2098-01-01T00:00:00.001Z');
    expect(loser.status).toBe(409);
    expect(loser.body.error.code).toBe('conflict');
    expect(await get(token, link.id)).toMatchObject({
      title: 'A',
      tags: ['a-tag'],
      updatedAt: '2098-01-01T00:00:00.001Z',
    });
    const updates = await changeLogOf(link.id, 'update');
    expect(updates).toHaveLength(1);
    expect(JSON.parse(updates[0]!.after_json as string).title).toBe('A');
    expect(await count('SELECT count(*) AS n FROM tag WHERE name = ?', loserTag)).toBe(0);
  });

  it('logs each change at the updated_at it gives the link, never before it', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host, { title: 'T1' });
    // a stored updated_at ahead of the clock: the edit's stamp is old + 1 ms
    await env.DB.prepare("UPDATE link SET updated_at = '2098-01-01T00:00:00.000Z' WHERE id = ?")
      .bind(link.id)
      .run();
    const tagName = `t-${crypto.randomUUID().slice(0, 8)}`;
    const res = await callApi(token, 'PATCH', `/links/${link.id}`, {
      title: 'T2',
      tags: [tagName],
    });
    expect(res.body.updatedAt).toBe('2098-01-01T00:00:00.001Z');
    const [update] = await changeLogOf(link.id, 'update');
    expect(update!.created_at).toBe('2098-01-01T00:00:00.001Z');
    const tag = await env.DB.prepare('SELECT created_at FROM tag WHERE name = ?')
      .bind(tagName)
      .first<{ created_at: string }>();
    expect(tag!.created_at).toBe('2098-01-01T00:00:00.001Z');

    expect((await callApi(token, 'DELETE', `/links/${link.id}`)).status).toBe(204);
    const [deleted] = await changeLogOf(link.id, 'delete');
    expect(JSON.parse(deleted!.before_json as string).updatedAt).toBe(
      '2098-01-01T00:00:00.001Z',
    );
    expect(deleted!.created_at).toBe('2098-01-01T00:00:00.002Z');
  });

  it('refuses a delete and writes nothing', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host);
    const res = await callApi(token, 'DELETE', `/links/${link.id}`, undefined, {
      DB: concurrentEdit(link.id),
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: 'conflict', message: CONFLICT });
    expect((await callApi(token, 'GET', `/links/${link.id}`)).status).toBe(200);
    expect(await changeLogOf(link.id, 'delete')).toHaveLength(0);
  });
});

describe('DELETE /links/{id}', () => {
  it('deletes the link, its KV record and its tags, and logs it', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host, { tags: ['a', 'b'] });
    const last = await get(token, link.id);
    const res = await callApi(token, 'DELETE', `/links/${link.id}`);
    expect(res.status).toBe(204);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body).toBeNull();
    expect((await callApi(token, 'GET', `/links/${link.id}`)).status).toBe(404);
    expect(await kvRecord(host, link.slug)).toBeNull();
    const rows = await changeLogOf(link.id, 'delete');
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!.before_json as string)).toEqual(last);
    expect(rows[0]!.after_json).toBeNull();
    expect(await changeLogOf(link.id, 'create')).toHaveLength(1);
    expect(await count('SELECT count(*) AS n FROM link_tag WHERE link_id = ?', link.id)).toBe(0);

    const again = await callApi(token, 'DELETE', `/links/${link.id}`);
    expect(again.status).toBe(404);
    expect(again.body.error.code).toBe('not_found');
  });

  it('answers 404 for another account link and keeps it', async () => {
    const { token } = await setup();
    const theirs = await setup();
    const link = await newLink(theirs.token, theirs.host);
    const res = await callApi(token, 'DELETE', `/links/${link.id}`);
    expect(res.status).toBe(404);
    expect((await callApi(theirs.token, 'GET', `/links/${link.id}`)).status).toBe(200);
  });

  it('answers 204 when KV is down, and logs it', async () => {
    const { token, host } = await setup();
    const link = await newLink(token, host);
    const failing = {
      put: async () => {
        throw new Error('kv down');
      },
      delete: async () => {
        throw new Error('kv down');
      },
    } as unknown as KVNamespace;
    const logs = captureLogs();
    const res = await callApi(token, 'DELETE', `/links/${link.id}`, undefined, {
      LINKS: failing,
    });
    expect(res.status).toBe(204);
    expect((await callApi(token, 'GET', `/links/${link.id}`)).status).toBe(404);
    expect(logs.text()).toContain('kv sync failed');
  });
});

describe('updateLink options (Decision 14)', () => {
  // A service context for the account's API token, as the REST API
  // builds one.
  function contextOf(accountId: string, tokenId: string): ServiceContext {
    return {
      env,
      accountId,
      actor: { kind: 'api_token', id: tokenId },
      now: new Date(),
      waitUntil: () => {},
    };
  }

  async function account() {
    const { accountId, token, tokenId } = await newAccount();
    const host = await createDomainViaApi(token);
    return { ctx: contextOf(accountId, tokenId), token, host };
  }

  it('refuses a stale expectUpdatedAt and writes nothing', async () => {
    const { ctx, token, host } = await account();
    const link = await newLink(token, host, { title: 'T1' });
    const err = await updateLink(
      ctx,
      link.id,
      { title: 'T2' },
      { expectUpdatedAt: '2000-01-01T00:00:00.000Z' },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiFailure);
    expect(err).toMatchObject({ status: 409, code: 'conflict', message: CONFLICT });
    expect(await get(token, link.id)).toMatchObject({ title: 'T1', updatedAt: link.updatedAt });
    expect(await changeLogOf(link.id, 'update')).toHaveLength(0);
  });

  it('writes batchId to the change_log row', async () => {
    const { ctx, token, host } = await account();
    const link = await newLink(token, host, { title: 'T1' });
    const updated = await updateLink(
      ctx,
      link.id,
      { title: 'T2' },
      { expectUpdatedAt: link.updatedAt, batchId: 'b1' },
    );
    expect(updated.title).toBe('T2');
    const [row] = await changeLogOf(link.id, 'update');
    expect(row!.batch_id).toBe('b1');
  });

  it('leaves batch_id NULL without options', async () => {
    const { ctx, token, host } = await account();
    const link = await newLink(token, host, { title: 'T1' });
    await updateLink(ctx, link.id, { title: 'T2' });
    const [row] = await changeLogOf(link.id, 'update');
    expect(row!.batch_id).toBeNull();
    const [created] = await changeLogOf(link.id, 'create');
    expect(created!.batch_id).toBeNull();
  });
});

describe('PATCH /api/links/:id health', () => {
  it('resets health when the destination changes and keeps it otherwise', async () => {
    const { token, host } = await setup();
    const made = await createLinkViaApi(token, { domain: host, destination: OLD, openGraph: 'skip' });
    const checked = { status: 'not_found', httpStatus: 404, checkedAt: '2026-12-13T00:00:00.000Z' };
    await setHealth(made.id, checked.status, checked.httpStatus, checked.checkedAt);

    const titled = await callApi(token, 'PATCH', `/links/${made.id}`, { title: 'T' });
    expect(titled.status).toBe(200);
    expect(titled.body.health).toEqual(checked);

    const moved = await callApi(token, 'PATCH', `/links/${made.id}`, {
      destination: NEW,
      openGraph: 'skip',
    });
    expect(moved.status).toBe(200);
    expect(moved.body.health).toEqual({ status: null, httpStatus: null, checkedAt: null });
    const again = await callApi(token, 'GET', `/links/${made.id}`);
    expect(again.body.health).toEqual({ status: null, httpStatus: null, checkedAt: null });
  });
});
