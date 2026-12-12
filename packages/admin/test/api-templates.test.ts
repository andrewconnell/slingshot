import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { findTemplateById } from '../src/templates/lookup';
import { callApi, createDomainViaApi, newAccount, racingDb } from './helpers/api';

async function makeTemplate(
  token: string,
  domain: string,
  name = 'social-linkedin',
  extra: Record<string, unknown> = {},
) {
  const res = await callApi(token, 'POST', '/templates', { name, domain, ...extra });
  expect(res.status).toBe(201);
  return res.body;
}

describe('create and read', () => {
  it('creates, gets and lists a template', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const other = await createDomainViaApi(token);
    const res = await callApi(token, 'POST', '/templates', {
      name: 'social-linkedin',
      domain: host,
      tags: ['social'],
      utm: { source: 'linkedin', medium: 'social' },
      slugPattern: '{stem}-li',
    });
    expect(res.status).toBe(201);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const expected = {
      id: res.body.id,
      name: 'social-linkedin',
      domain: host,
      tags: ['social'],
      utm: { source: 'linkedin', medium: 'social', campaign: null, term: null, content: null },
      slugPattern: '{stem}-li',
      defaultExpiry: null,
      ogPassthrough: false,
      createdAt: res.body.createdAt,
      updatedAt: res.body.createdAt,
    };
    expect(res.body).toEqual(expected);
    const got = await callApi(token, 'GET', '/templates/social-linkedin');
    expect(got.status).toBe(200);
    expect(got.headers.get('Cache-Control')).toBe('no-store');
    expect(got.body).toEqual(expected);
    const listed = await callApi(token, 'GET', `/templates?domain=${host}`);
    expect(listed.headers.get('Cache-Control')).toBe('no-store');
    expect(listed.body.templates).toEqual([expected]);
    const excluded = await callApi(token, 'GET', `/templates?domain=${other}`);
    expect(excluded.body.templates).toEqual([]);
    const all = await callApi(token, 'GET', '/templates');
    expect(all.body.templates).toEqual([expected]);
    const unknownFilter = await callApi(token, 'GET', '/templates?domain=nope.example.net');
    expect(unknownFilter.body.templates).toEqual([]);
  });

  it('stores an expiry and og passthrough', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const t = await makeTemplate(token, host, 'x', { defaultExpiry: 'P30D', ogPassthrough: true });
    expect(t).toMatchObject({ defaultExpiry: 'P30D', ogPassthrough: true, tags: [] });
  });

  it('refuses invalid fields with invalid_request', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const bodies: Array<[Record<string, unknown>, string]> = [
      [{ name: 'Social' }, 'name'],
      [{ name: '-x' }, 'name'],
      [{ name: 'a'.repeat(65) }, 'name'],
      [{ name: 'ok', slugPattern: '.{stem}' }, 'slugPattern'],
      [{ name: 'ok', slugPattern: '{Stem}' }, 'slugPattern'],
      [{ name: 'ok', defaultExpiry: 'P1S' }, 'defaultExpiry'],
      [{ name: 'ok', defaultExpiry: 'P0D' }, 'defaultExpiry'],
      [{ name: 'ok', defaultExpiry: 'PT0M' }, 'defaultExpiry'],
    ];
    for (const [body, field] of bodies) {
      const res = await callApi(token, 'POST', '/templates', { domain: host, ...body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('invalid_request');
      expect(res.body.error.message).toContain(field);
    }
  });

  it('refuses an unknown domain and another account domain', async () => {
    const mine = await newAccount();
    const theirs = await newAccount();
    const theirHost = await createDomainViaApi(theirs.token);
    for (const domain of ['nope.example.net', theirHost, 'not a host']) {
      const res = await callApi(mine.token, 'POST', '/templates', { name: 'a', domain });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('unknown_domain');
    }
  });

  it('answers unknown_domain when the domain is deleted after the lookup', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const db = racingDb(async (raw) => {
      await raw.prepare('DELETE FROM domain WHERE hostname = ?').bind(host).run();
    });
    const res = await callApi(
      token,
      'POST',
      '/templates',
      { name: 'fk-race', domain: host },
      { DB: db },
    );
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('unknown_domain');
    const row = await env.DB.prepare("SELECT 1 FROM template WHERE name = 'fk-race'").first();
    expect(row).toBeNull();
  });

  it('keeps names unique per account', async () => {
    const a = await newAccount();
    const b = await newAccount();
    const hostA = await createDomainViaApi(a.token);
    const hostB = await createDomainViaApi(b.token);
    await makeTemplate(a.token, hostA, 'same');
    const again = await callApi(a.token, 'POST', '/templates', { name: 'same', domain: hostA });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('template_exists');
    await makeTemplate(b.token, hostB, 'same');
  });

  it('shows no tags for a malformed default_tags', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const t = await makeTemplate(token, host, 'broken');
    for (const bad of ['not json', '{"a":1}', '[1]']) {
      await env.DB.prepare('UPDATE template SET default_tags = ? WHERE id = ?')
        .bind(bad, t.id)
        .run();
      const res = await callApi(token, 'GET', '/templates/broken');
      expect(res.body.tags).toEqual([]);
    }
  });

  it('answers 404 for an unknown name', async () => {
    const { token } = await newAccount();
    const res = await callApi(token, 'GET', '/templates/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });
});

describe('update', () => {
  it('merges utm per key, replaces tags and clears with null', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    await makeTemplate(token, host, 'social-linkedin', {
      tags: ['a', 'b'],
      utm: { source: 'linkedin', medium: 'social' },
      slugPattern: '{stem}-li',
      defaultExpiry: 'P7D',
    });
    const res = await callApi(token, 'PATCH', '/templates/social-linkedin', {
      utm: { medium: null, campaign: 'launch' },
      tags: ['c'],
      slugPattern: null,
      defaultExpiry: null,
      ogPassthrough: true,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body).toMatchObject({
      utm: { source: 'linkedin', medium: null, campaign: 'launch', term: null, content: null },
      tags: ['c'],
      slugPattern: null,
      defaultExpiry: null,
      ogPassthrough: true,
    });
    const got = await callApi(token, 'GET', '/templates/social-linkedin');
    expect(got.body).toEqual(res.body);
    const cleared = await callApi(token, 'PATCH', '/templates/social-linkedin', { tags: [] });
    expect(cleared.body.tags).toEqual([]);
    const off = await callApi(token, 'PATCH', '/templates/social-linkedin', {
      ogPassthrough: false,
    });
    expect(off.body.ogPassthrough).toBe(false);
  });

  it('renames a template', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    await makeTemplate(token, host, 'social-linkedin');
    await makeTemplate(token, host, 'other');
    const res = await callApi(token, 'PATCH', '/templates/social-linkedin', { name: 'social-li' });
    expect(res.status).toBe(200);
    expect((await callApi(token, 'GET', '/templates/social-linkedin')).status).toBe(404);
    expect((await callApi(token, 'GET', '/templates/social-li')).status).toBe(200);
    const clash = await callApi(token, 'PATCH', '/templates/social-li', { name: 'other' });
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe('template_exists');
  });

  it('refuses a domain change, an empty body and an unknown name', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    await makeTemplate(token, host, 't');
    const moved = await callApi(token, 'PATCH', '/templates/t', { domain: 'x.test' });
    expect(moved.status).toBe(400);
    const empty = await callApi(token, 'PATCH', '/templates/t', {});
    expect(empty.status).toBe(400);
    expect(empty.body.error).toEqual({
      code: 'invalid_request',
      message: 'Send at least one field to change.',
    });
    const zero = await callApi(token, 'PATCH', '/templates/t', { defaultExpiry: 'P0D' });
    expect(zero.status).toBe(400);
    const missing = await callApi(token, 'PATCH', '/templates/nope', { ogPassthrough: true });
    expect(missing.status).toBe(404);
  });

  it('answers 404 when the template is deleted during the update', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const t = await makeTemplate(token, host, 't');
    const res = await callApi(
      token,
      'PATCH',
      '/templates/t',
      { ogPassthrough: true },
      {
        DB: racingDb(async (db) => {
          await db.prepare('DELETE FROM template WHERE id = ?').bind(t.id).run();
        }),
      },
    );
    expect(res.status).toBe(404);
  });
});

describe('domain default template', () => {
  it('sets, refuses the delete while a default, and clears', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const otherHost = await createDomainViaApi(token);
    await makeTemplate(token, host, 'social-linkedin');
    await makeTemplate(token, otherHost, 'elsewhere');

    const set = await callApi(token, 'PATCH', `/domains/${host}`, {
      defaultTemplate: 'social-linkedin',
    });
    expect(set.status).toBe(200);
    expect(set.body.defaultTemplate).toBe('social-linkedin');

    const mismatch = await callApi(token, 'PATCH', `/domains/${host}`, {
      defaultTemplate: 'elsewhere',
    });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error.code).toBe('template_domain_mismatch');
    expect(mismatch.body.error.message).toBe(`Template elsewhere belongs to ${otherHost}.`);

    const unknown = await callApi(token, 'PATCH', `/domains/${host}`, { defaultTemplate: 'nope' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('unknown_template');

    const foreign = await newAccount();
    const foreignHost = await createDomainViaApi(foreign.token);
    await makeTemplate(foreign.token, foreignHost, 'foreign-template');
    const crossAccount = await callApi(token, 'PATCH', `/domains/${host}`, {
      defaultTemplate: 'foreign-template',
    });
    expect(crossAccount.status).toBe(400);
    expect(crossAccount.body.error.code).toBe('unknown_template');

    const blocked = await callApi(token, 'DELETE', '/templates/social-linkedin');
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('template_in_use');
    expect(blocked.body.error.message).toBe(
      `This template is the default for ${host}. Unset it first.`,
    );

    await callApi(token, 'PATCH', `/domains/${host}`, { defaultTemplate: null });
    const removed = await callApi(token, 'DELETE', '/templates/social-linkedin');
    expect(removed.status).toBe(204);
    expect(removed.headers.get('Cache-Control')).toBe('no-store');
    expect((await callApi(token, 'GET', '/templates/social-linkedin')).status).toBe(404);
  });

  it('refuses a delete when the template becomes a default meanwhile', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const t = await makeTemplate(token, host, 't');
    const res = await callApi(token, 'DELETE', '/templates/t', undefined, {
      DB: racingDb(async (db) => {
        await db
          .prepare('UPDATE domain SET default_template_id = ? WHERE hostname = ?')
          .bind(t.id, host)
          .run();
      }),
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('template_in_use');
    expect((await callApi(token, 'GET', '/templates/t')).status).toBe(200);
  });

  it('refuses a default when the template is deleted meanwhile', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const t = await makeTemplate(token, host, 't');
    const res = await callApi(
      token,
      'PATCH',
      `/domains/${host}`,
      { defaultTemplate: 't' },
      {
        DB: racingDb(async (db) => {
          await db.prepare('DELETE FROM template WHERE id = ?').bind(t.id).run();
        }),
      },
    );
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('unknown_template');
    expect((await callApi(token, 'GET', `/domains/${host}`)).body.defaultTemplate).toBeNull();
  });

  it('answers 404 when the template is deleted before a delete runs', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const t = await makeTemplate(token, host, 't');
    const res = await callApi(token, 'DELETE', '/templates/t', undefined, {
      DB: racingDb(async (db) => {
        await db.prepare('DELETE FROM template WHERE id = ?').bind(t.id).run();
      }),
    });
    expect(res.status).toBe(404);
  });

  it('keeps concurrent PATCHes of different domain fields', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    await makeTemplate(token, host, 't');
    const res = await callApi(
      token,
      'PATCH',
      `/domains/${host}`,
      { defaultTemplate: 't' },
      {
        DB: racingDb(async (db) => {
          await db
            .prepare('UPDATE domain SET root_destination = ? WHERE hostname = ?')
            .bind('https://example.com/root', host)
            .run();
        }),
      },
    );
    expect(res.status).toBe(200);
    const after = await callApi(token, 'GET', `/domains/${host}`);
    expect(after.body).toMatchObject({
      rootDestination: 'https://example.com/root',
      defaultTemplate: 't',
    });
  });

  it('deletes a domain with its templates, also its default template', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    await makeTemplate(token, host, 'a');
    await makeTemplate(token, host, 'b');
    await callApi(token, 'PATCH', `/domains/${host}`, { defaultTemplate: 'b' });
    const res = await callApi(token, 'DELETE', `/domains/${host}`);
    expect(res.status).toBe(204);
    expect((await callApi(token, 'GET', '/templates/a')).status).toBe(404);
    expect((await callApi(token, 'GET', '/templates/b')).status).toBe(404);
  });
});

describe('other account', () => {
  it('cannot see, change or delete a template of another account', async () => {
    const mine = await newAccount();
    const theirs = await newAccount();
    const host = await createDomainViaApi(theirs.token);
    const t = await makeTemplate(theirs.token, host, 'private');
    expect((await callApi(mine.token, 'GET', '/templates/private')).status).toBe(404);
    expect(
      (await callApi(mine.token, 'PATCH', '/templates/private', { ogPassthrough: true })).status,
    ).toBe(404);
    expect((await callApi(mine.token, 'DELETE', '/templates/private')).status).toBe(404);
    expect((await callApi(mine.token, 'GET', '/templates')).body.templates).toEqual([]);
    const row = await env.DB.prepare('SELECT og_passthrough FROM template WHERE id = ?')
      .bind(t.id)
      .first();
    expect(row).toEqual({ og_passthrough: 0 });
  });
});

describe('findTemplateById', () => {
  it('finds a template of the account only', async () => {
    const mine = await newAccount();
    const theirs = await newAccount();
    const host = await createDomainViaApi(mine.token);
    const t = await makeTemplate(mine.token, host, 't');
    const ctx = (accountId: string) => ({
      env,
      accountId,
      actor: { kind: 'api_token' as const, id: 'x' },
      now: new Date(),
      waitUntil: () => {},
    });
    expect((await findTemplateById(ctx(mine.accountId), t.id))?.name).toBe('t');
    expect(await findTemplateById(ctx(theirs.accountId), t.id)).toBeNull();
  });
});
