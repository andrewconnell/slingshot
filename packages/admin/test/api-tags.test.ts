import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { callApi, createDomainViaApi, createLinkViaApi, newAccount, racingDb } from './helpers/api';

async function link(token: string, host: string, slug: string, tags: string[]) {
  return createLinkViaApi(token, { domain: host, slug, destination: 'https://example.com/a', tags });
}

describe('GET /tags', () => {
  it('lists tags with link counts in binary order, no-store', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    await link(token, host, 'a', ['social']);
    await link(token, host, 'b', ['social']);
    await link(token, host, 'c', ['Social']);
    const res = await callApi(token, 'GET', '/tags');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body).toEqual({
      tags: [
        { name: 'Social', linkCount: 1 },
        { name: 'social', linkCount: 2 },
      ],
    });
  });

  it('never shows another account tags', async () => {
    const mine = await newAccount();
    const theirs = await newAccount();
    const host = await createDomainViaApi(theirs.token);
    await link(theirs.token, host, 'a', ['theirs-only']);
    const res = await callApi(mine.token, 'GET', '/tags');
    expect(res.body).toEqual({ tags: [] });
  });
});

describe('DELETE /tags/{name}', () => {
  it('deletes a tag left with no links', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const made = await link(token, host, 'a', ['gone']);
    const patched = await callApi(token, 'PATCH', `/links/${made.id}`, { tags: [] });
    expect(patched.status).toBe(200);
    expect((await callApi(token, 'GET', '/tags')).body.tags).toEqual([
      { name: 'gone', linkCount: 0 },
    ]);
    const res = await callApi(token, 'DELETE', '/tags/gone');
    expect(res.status).toBe(204);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect((await callApi(token, 'GET', '/tags')).body).toEqual({ tags: [] });
  });

  it('refuses a tag in use with tag_in_use', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    await link(token, host, 'a', ['social']);
    await link(token, host, 'b', ['social']);
    const res = await callApi(token, 'DELETE', '/tags/social');
    expect(res.status).toBe(409);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body.error.code).toBe('tag_in_use');
    expect(res.body.error.message).toBe('Tag social is on 2 links. Remove it from them first.');
    expect((await callApi(token, 'GET', '/tags')).body.tags).toHaveLength(1);
  });

  it('says 1 link, not 1 links', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    await link(token, host, 'a', ['solo']);
    const res = await callApi(token, 'DELETE', '/tags/solo');
    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe('Tag solo is on 1 link. Remove it from it first.');
  });

  it('round-trips a name with a space and a slash', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const made = await link(token, host, 'a', ['a b/c']);
    expect((await callApi(token, 'GET', '/tags')).body.tags).toEqual([
      { name: 'a b/c', linkCount: 1 },
    ]);
    await callApi(token, 'PATCH', `/links/${made.id}`, { tags: [] });
    const res = await callApi(token, 'DELETE', '/tags/a%20b%2Fc');
    expect(res.status).toBe(204);
    expect((await callApi(token, 'GET', '/tags')).body).toEqual({ tags: [] });
  });

  it('answers 404 for an unknown tag and for another account tag', async () => {
    const mine = await newAccount();
    const theirs = await newAccount();
    const host = await createDomainViaApi(theirs.token);
    await link(theirs.token, host, 'a', ['theirs-only']);
    const unknown = await callApi(mine.token, 'DELETE', '/tags/nope');
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get('Cache-Control')).toBe('no-store');
    const other = await callApi(mine.token, 'DELETE', '/tags/theirs-only');
    expect(other.status).toBe(404);
    expect((await callApi(theirs.token, 'GET', '/tags')).body.tags).toHaveLength(1);
  });

  it('refuses a name longer than a tag can be with 400', async () => {
    const { token } = await newAccount();
    const res = await callApi(token, 'DELETE', `/tags/${'a'.repeat(65)}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body.error.code).toBe('invalid_request');
  });

  it('answers 409 when a link is tagged between the read and the delete', async () => {
    const { token, accountId } = await newAccount();
    const host = await createDomainViaApi(token);
    const made = await link(token, host, 'a', ['racy']);
    await callApi(token, 'PATCH', `/links/${made.id}`, { tags: [] });
    const tag = await env.DB.prepare('SELECT id FROM tag WHERE account_id = ? AND name = ?')
      .bind(accountId, 'racy')
      .first<{ id: string }>();
    const res = await callApi(token, 'DELETE', '/tags/racy', undefined, {
      DB: racingDb(async (db) => {
        await db
          .prepare('INSERT INTO link_tag (link_id, tag_id) VALUES (?, ?)')
          .bind(made.id, tag!.id)
          .run();
      }),
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('tag_in_use');
    expect((await callApi(token, 'GET', '/tags')).body.tags).toEqual([
      { name: 'racy', linkCount: 1 },
    ]);
  });
});
