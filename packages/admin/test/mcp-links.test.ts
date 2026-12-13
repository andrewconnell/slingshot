import { kvLinkKey } from '@andrewconnell/slingshot-core';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { Link } from '../src/links/schemas';
import { changedFields } from '../src/mcp/tools/links';
import { callApi, createDomainViaApi, newAccount } from './helpers/api';
import { mockFetch } from './helpers/fetch-mock';
import { callTool } from './helpers/mcp';

const DEST = 'https://example.com/a';

async function setup() {
  const account = await newAccount();
  const host = await createDomainViaApi(account.token);
  return { ...account, host };
}

// Creates a link through the tool and returns it.
// reason: tests read arbitrary structured content
async function create(token: string, host: string, slug: string, extra = {}): Promise<any> {
  const res = await callTool(token, 'create_link', {
    domain: host,
    slug,
    destination: DEST,
    openGraph: 'skip',
    ...extra,
  });
  expect(res.isError, res.text[0]).toBe(false);
  return res.structured.link;
}

async function changeLog(linkId: string): Promise<Array<Record<string, unknown>>> {
  const { results } = await env.DB.prepare('SELECT * FROM change_log WHERE link_id = ?')
    .bind(linkId)
    .all<Record<string, unknown>>();
  return results;
}

describe('create_link', () => {
  it('creates through the link service', async () => {
    const { token, tokenId, host } = await setup();
    const res = await callTool(token, 'create_link', {
      domain: host,
      slug: 'Ab',
      destination: DEST,
      tags: ['x'],
      openGraph: 'skip',
    });
    expect(res.isError).toBe(false);
    expect(res.structured.link.slug).toBe('Ab');
    expect(res.structured.link.shortUrl).toBe(`https://${host}/Ab`);
    expect(res.text[0]).toBe(`Created https://${host}/Ab → ${DEST}`);
    expect(await env.LINKS.get(kvLinkKey(host, 'Ab'))).not.toBeNull();
    const rows = await changeLog(res.structured.link.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'create',
      actor_kind: 'api_token',
      actor_id: tokenId,
      batch_id: null,
    });
  });

  it('refuses to set the import source', async () => {
    const { token, host } = await setup();
    const res = await callTool(token, 'create_link', {
      domain: host,
      slug: 'Ab',
      destination: DEST,
      source: 'shortio-import',
      openGraph: 'skip',
    });
    expect(res.isError || res.rpcError !== null).toBe(true);
    const row = await env.DB.prepare(
      'SELECT count(*) AS n FROM link l JOIN domain d ON d.id = l.domain_id WHERE d.hostname = ?',
    )
      .bind(host)
      .first<{ n: number }>();
    expect(row!.n).toBe(0);
  });

  it('refuses a taken slug', async () => {
    const { token, host } = await setup();
    await create(token, host, 'Ab');
    const res = await callTool(token, 'create_link', {
      domain: host,
      slug: 'Ab',
      destination: DEST,
      openGraph: 'skip',
    });
    expect(res.isError).toBe(true);
    expect(res.text[0]).toMatch(/^slug_taken:/);
  });
});

describe('create_link_from_template', () => {
  it('fills the link from the template and fetches OpenGraph', async () => {
    const { token, host } = await setup();
    const made = await callApi(token, 'POST', '/templates', {
      name: 'social-linkedin',
      domain: host,
      tags: ['social'],
      utm: { source: 'linkedin', medium: 'social' },
      slugPattern: '{stem}-li',
    });
    expect(made.status).toBe(201);
    mockFetch({
      'GET https://example.com/post': () =>
        new Response('<html><head><title>Post</title></head></html>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
    });
    const res = await callTool(token, 'create_link_from_template', {
      template: 'social-linkedin',
      destination: 'https://example.com/post',
      variables: { stem: 'launch' },
    });
    expect(res.isError, res.text[0]).toBe(false);
    const link = res.structured.link;
    expect(link.slug).toBe('launch-li');
    expect(link.tags).toEqual(['social']);
    expect(link.utm.source).toBe('linkedin');
    expect(link.utm.medium).toBe('social');
    expect(link.og.title).toBe('Post');

    const missing = await callTool(token, 'create_link_from_template', {
      template: 'social-linkedin',
      destination: 'https://example.com/post',
    });
    expect(missing.isError).toBe(true);
    expect(missing.text[0]).toMatch(/^missing_variable:/);
  });
});

describe('get_link', () => {
  it('short URL lookup is case-sensitive', async () => {
    const { token, host } = await setup();
    const upper = await create(token, host, 'Ab');
    await create(token, host, 'ab');

    const byUrl = await callTool(token, 'get_link', {
      shortUrl: `https://${host.toUpperCase()}/Ab/`,
    });
    expect(byUrl.isError, byUrl.text[0]).toBe(false);
    expect(byUrl.structured.link.id).toBe(upper.id);
    expect(byUrl.text[0]).toBe(`https://${host}/Ab → ${DEST}`);

    const wrongCase = await callTool(token, 'get_link', { shortUrl: `https://${host}/AB` });
    expect(wrongCase.isError).toBe(true);
    expect(wrongCase.text[0]).toBe('not_found: No such link.');

    const notUrl = await callTool(token, 'get_link', { shortUrl: 'not a url' });
    expect(notUrl.text[0]).toBe(
      'invalid_request: shortUrl must be a URL such as https://aconn.me/abc',
    );

    const neither = await callTool(token, 'get_link', {});
    expect(neither.text[0]).toBe('invalid_request: Pass exactly one of id or shortUrl.');
    const both = await callTool(token, 'get_link', {
      id: upper.id,
      shortUrl: `https://${host}/Ab`,
    });
    expect(both.text[0]).toBe('invalid_request: Pass exactly one of id or shortUrl.');

    const byId = await callTool(token, 'get_link', { id: upper.id });
    expect(byId.structured.link.id).toBe(upper.id);
  });

  it('answers not_found for what is not a link of the account', async () => {
    const { token, host } = await setup();
    await create(token, host, 'Ab');
    const other = await setup();
    for (const shortUrl of [
      `ftp://${host}/Ab`,
      'https://127.0.0.1/Ab',
      'https://[::1]/Ab',
      `https://${host}/Ab+`,
      `https://${host}/`,
      `https://${host}/a/b`,
      `https://${other.host}/Ab`,
    ]) {
      const res = await callTool(token, 'get_link', { shortUrl });
      expect(res.isError, shortUrl).toBe(true);
      expect(res.text[0], shortUrl).toBe(
        shortUrl.startsWith('ftp:')
          ? 'invalid_request: shortUrl must be a URL such as https://aconn.me/abc'
          : 'not_found: No such link.',
      );
    }
    // another account's link is never reachable by its short URL
    const res = await callTool(other.token, 'get_link', { shortUrl: `https://${host}/Ab` });
    expect(res.text[0]).toBe('not_found: No such link.');
  });
});

describe('update_link', () => {
  it('reports the changed fields and writes one change_log row', async () => {
    const { token, host } = await setup();
    const link = await create(token, host, 'Ab', { tags: ['x'] });
    const first = await callTool(token, 'update_link', { id: link.id, title: 'T', tags: ['y'] });
    expect(first.isError, first.text[0]).toBe(false);
    expect(first.structured.changed).toEqual(['title', 'tags']);
    expect(first.structured.link.title).toBe('T');
    expect(first.text[0]).toBe(`Updated https://${host}/Ab: title, tags`);

    const again = await callTool(token, 'update_link', { id: link.id, title: 'T', tags: ['y'] });
    expect(again.structured.changed).toEqual([]);
    expect(again.text[0]).toBe(`No change to https://${host}/Ab.`);

    const updates = (await changeLog(link.id)).filter((r) => r.action === 'update');
    expect(updates).toHaveLength(1);
  });

  it('refuses an unknown key with the schema error', async () => {
    const { token, host } = await setup();
    const link = await create(token, host, 'Ab');
    const res = await callTool(token, 'update_link', { id: link.id, title: 'T', extra: 1 });
    expect(res.isError).toBe(true);
    expect(res.text.join('\n')).toMatch(/unrecognized key|extra/i);
    expect(res.text[0]).not.toMatch(/^(invalid_request|not_found|conflict):/);
    const same = await callTool(token, 'get_link', { id: link.id });
    expect(same.structured.link.title).toBe(link.title);
  });

  it("answers not_found for another account's link and leaves it alone", async () => {
    const mine = await newAccount();
    const theirs = await setup();
    const link = await create(theirs.token, theirs.host, 'Ab');
    const upd = await callTool(mine.token, 'update_link', { id: link.id, title: 'Mine' });
    expect(upd.isError).toBe(true);
    expect(upd.text[0]).toMatch(/^not_found:/);
    const del = await callTool(mine.token, 'delete_link', { id: link.id });
    expect(del.isError).toBe(true);
    expect(del.text[0]).toMatch(/^not_found:/);
    const after = await callTool(theirs.token, 'get_link', { id: link.id });
    expect(after.structured.link).toEqual(link);
  });

  it('refuses an empty change', async () => {
    const { token, host } = await setup();
    const link = await create(token, host, 'Ab');
    const res = await callTool(token, 'update_link', { id: link.id });
    expect(res.isError).toBe(true);
    expect(res.text[0]).toMatch(/^invalid_request:/);
  });
});

describe('delete_link', () => {
  it('deletes the link and its KV record', async () => {
    const { token, host } = await setup();
    const link = await create(token, host, 'Ab');
    const res = await callTool(token, 'delete_link', { id: link.id });
    expect(res.isError).toBe(false);
    expect(res.structured).toEqual({ deleted: { id: link.id, shortUrl: `https://${host}/Ab` } });
    expect(res.text[0]).toBe(`Deleted https://${host}/Ab and its click history.`);
    expect(await env.LINKS.get(kvLinkKey(host, 'Ab'))).toBeNull();
    expect((await callApi(token, 'GET', `/links/${link.id}`)).status).toBe(404);
  });

  it('answers not_found for an unknown link', async () => {
    const { token } = await setup();
    const res = await callTool(token, 'delete_link', { id: crypto.randomUUID() });
    expect(res.text[0]).toBe('not_found: No such link.');
  });
});

describe('search_links', () => {
  it('pages with a cursor', async () => {
    const { token, host } = await setup();
    await create(token, host, 'one', { tags: ['x'] });
    await create(token, host, 'two', { tags: ['x'] });
    const res = await callTool(token, 'search_links', { tag: 'x', limit: 1 });
    expect(res.isError).toBe(false);
    expect(res.structured.links).toHaveLength(1);
    expect(typeof res.structured.nextCursor).toBe('string');
    expect(res.text[0]).toBe(`1 link. More: pass cursor ${res.structured.nextCursor}.`);
    const next = await callTool(token, 'search_links', {
      tag: 'x',
      limit: 1,
      cursor: res.structured.nextCursor,
    });
    expect(next.structured.links).toHaveLength(1);
    expect(next.structured.links[0].id).not.toBe(res.structured.links[0].id);
  });

  it('has no cursor on the last page', async () => {
    const { token, host } = await setup();
    await create(token, host, 'one');
    const res = await callTool(token, 'search_links', { domain: host });
    expect(res.structured.nextCursor).toBeNull();
    expect(res.text[0]).toBe('1 link.');
  });

  it('answers an empty page for a domain that is not a hostname', async () => {
    const { token } = await setup();
    const res = await callTool(token, 'search_links', { domain: 'not a host' });
    expect(res.structured).toEqual({ links: [], nextCursor: null });
    expect(res.text[0]).toBe('0 links.');
  });

  it('refuses a string limit', async () => {
    const { token } = await setup();
    const res = await callTool(token, 'search_links', { limit: '1' });
    expect(res.isError || res.rpcError !== null).toBe(true);
  });
});

describe('tags', () => {
  it('lists and deletes tags', async () => {
    const { token, host } = await setup();
    const link = await create(token, host, 'Ab', { tags: ['x'] });
    const list = await callTool(token, 'list_tags');
    expect(list.structured.tags).toEqual([{ name: 'x', linkCount: 1 }]);
    expect(list.text[0]).toBe('1 tag.');

    const used = await callTool(token, 'delete_tag', { name: 'x' });
    expect(used.isError).toBe(true);
    expect(used.text[0]).toMatch(/^tag_in_use:/);

    await callTool(token, 'delete_link', { id: link.id });
    const done = await callTool(token, 'delete_tag', { name: 'x' });
    expect(done.isError).toBe(false);
    expect(done.structured).toEqual({ deleted: 'x' });
    expect(done.text[0]).toBe('Deleted tag x.');
  });
});

describe('changedFields', () => {
  const link: Link = {
    id: crypto.randomUUID(),
    domain: 'a.example.net',
    slug: 'Ab',
    shortUrl: 'https://a.example.net/Ab',
    destination: DEST,
    title: null,
    status: 301,
    tags: [],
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
  };

  it('is empty for equal links', () => {
    expect(changedFields(link, structuredClone(link))).toEqual([]);
  });

  it('ignores updatedAt', () => {
    expect(changedFields(link, { ...link, updatedAt: '2026-02-01T00:00:00.000Z' })).toEqual([]);
  });

  it('names nested changes by their top-level key, in schema order', () => {
    const after = { ...link, utm: { ...link.utm, source: 'x' }, destination: 'https://e.com/b' };
    expect(changedFields(link, after)).toEqual(['destination', 'utm']);
  });
});
