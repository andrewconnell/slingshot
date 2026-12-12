import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { CreateLinkInput } from '../src/links/schemas';
import { createLink } from '../src/links/write';
import type { ServiceContext } from '../src/service/context';
import { callApi, createDomainViaApi, newAccount } from './helpers/api';

const DEST = 'https://www.example.com/post';
const RANDOM_SLUG = /^[2-9a-km-zA-HJ-NP-Z]{7}$/;
const DAY = 86_400_000;

async function setup(extra: Record<string, unknown> = {}) {
  const account = await newAccount();
  const host = await createDomainViaApi(account.token);
  const res = await callApi(account.token, 'POST', '/templates', {
    name: 'social-linkedin',
    domain: host,
    tags: ['social'],
    utm: { source: 'linkedin', medium: 'social' },
    slugPattern: '{stem}-li',
    defaultExpiry: 'P30D',
    ogPassthrough: true,
    ...extra,
  });
  expect(res.status).toBe(201);
  return { ...account, host };
}

async function linkCount(host: string): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT count(*) AS n FROM link l JOIN domain d ON d.id = l.domain_id WHERE d.hostname = ?',
  )
    .bind(host)
    .first<{ n: number }>();
  return row!.n;
}

const NO_UTM = { source: null, medium: null, campaign: null, term: null, content: null };

describe('create from a template', () => {
  it('fills the domain, slug, tags, utm, og passthrough and expiry', async () => {
    const { token, host } = await setup();
    const res = await callApi(token, 'POST', '/links', {
      template: 'social-linkedin',
      destination: DEST,
      variables: { stem: 'my-post', other: 'x' },
      tags: ['article'],
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      domain: host,
      slug: 'my-post-li',
      tags: ['article', 'social'],
      utm: { source: 'linkedin', medium: 'social', campaign: null },
      ogPassthrough: true,
    });
    const gap = Date.parse(res.body.expiresAt) - Date.parse(res.body.createdAt);
    expect(Math.abs(gap - 30 * DAY)).toBeLessThan(5000);
  });

  it('lets explicit values win, null included', async () => {
    const { token } = await setup();
    const res = await callApi(token, 'POST', '/links', {
      template: 'social-linkedin',
      destination: DEST,
      utm: { source: 'mail', medium: null },
      ogPassthrough: false,
      expiresAt: null,
      slug: 'custom',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      slug: 'custom',
      utm: { source: 'mail', medium: null },
      ogPassthrough: false,
      expiresAt: null,
    });
  });

  it('counts the expiry from startsAt', async () => {
    const { token } = await setup();
    const startsAt = new Date(Date.now() + 10 * DAY).toISOString();
    const res = await callApi(token, 'POST', '/links', {
      template: 'social-linkedin',
      destination: DEST,
      variables: { stem: 'later' },
      startsAt,
    });
    expect(res.status).toBe(201);
    expect(Date.parse(res.body.expiresAt) - Date.parse(startsAt)).toBe(30 * DAY);
  });

  it('never alters a taken patterned slug', async () => {
    const { token, host } = await setup();
    const body = { template: 'social-linkedin', destination: DEST, variables: { stem: 'dup' } };
    expect((await callApi(token, 'POST', '/links', body)).status).toBe(201);
    const again = await callApi(token, 'POST', '/links', body);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('slug_taken');
    expect(await linkCount(host)).toBe(1);
  });

  it('refuses a union of template and explicit tags over 20', async () => {
    const own = Array.from({ length: 15 }, (_, i) => `own-${i}`);
    const { token, host } = await setup({ tags: own });
    const body = { template: 'social-linkedin', destination: DEST, variables: { stem: 'a' } };
    const extra = Array.from({ length: 6 }, (_, i) => `extra-${i}`);
    const over = await callApi(token, 'POST', '/links', { ...body, tags: extra });
    expect(over.status).toBe(400);
    expect(over.body.error.code).toBe('invalid_request');
    expect(over.body.error.message).toContain('exceed 20');
    expect(await linkCount(host)).toBe(0);
    // duplicates of the template's tags do not count twice
    const ok = await callApi(token, 'POST', '/links', {
      ...body,
      tags: [...own.slice(0, 10), ...extra.slice(0, 5)],
    });
    expect(ok.status).toBe(201);
    expect(ok.body.tags).toHaveLength(20);
  });

  it('never satisfies a pattern variable from the prototype', async () => {
    const { token, host } = await setup({ slugPattern: '{constructor}-li' });
    const res = await callApi(token, 'POST', '/links', {
      template: 'social-linkedin',
      destination: DEST,
      variables: {},
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('missing_variable');
    expect(res.body.error.message).toContain('constructor');
    expect(await linkCount(host)).toBe(0);
  });

  it('names the missing variables', async () => {
    const { token } = await setup();
    const res = await callApi(token, 'POST', '/links', {
      template: 'social-linkedin',
      destination: DEST,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('missing_variable');
    expect(res.body.error.message).toBe('Template social-linkedin needs: stem.');
  });

  it('refuses an expansion that is not a valid slug', async () => {
    const { token, host } = await setup();
    for (const stem of ['my post', '../x', 'a'.repeat(126)]) {
      const res = await callApi(token, 'POST', '/links', {
        template: 'social-linkedin',
        destination: DEST,
        variables: { stem },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_slug');
      expect(res.body.error.message).toContain('Template social-linkedin gives slug');
    }
    expect(await linkCount(host)).toBe(0);
  });

  it('refuses an unknown template and a different domain', async () => {
    const { token, host } = await setup();
    const other = await createDomainViaApi(token);
    const unknown = await callApi(token, 'POST', '/links', { template: 'nope', destination: DEST });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('unknown_template');
    const mismatch = await callApi(token, 'POST', '/links', {
      template: 'social-linkedin',
      domain: other,
      destination: DEST,
      variables: { stem: 'a' },
    });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error.code).toBe('template_domain_mismatch');
    const sameDomain = await callApi(token, 'POST', '/links', {
      template: 'social-linkedin',
      domain: `${host.toUpperCase()}.`,
      destination: DEST,
      variables: { stem: 'a' },
    });
    expect(sameDomain.status).toBe(201);
  });

  it('refuses a template of another account', async () => {
    const { host } = await setup();
    const stranger = await newAccount();
    await createDomainViaApi(stranger.token);
    const res = await callApi(stranger.token, 'POST', '/links', {
      template: 'social-linkedin',
      domain: host,
      destination: DEST,
      variables: { stem: 'a' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('unknown_template');
  });

  it('applies the default template of a domain, unless template is null', async () => {
    const { token, host } = await setup();
    const set = await callApi(token, 'PATCH', `/domains/${host}`, {
      defaultTemplate: 'social-linkedin',
    });
    expect(set.status).toBe(200);
    const patterned = await callApi(token, 'POST', '/links', {
      domain: host,
      destination: DEST,
      variables: { stem: 'b' },
    });
    expect(patterned.body).toMatchObject({ slug: 'b-li', tags: ['social'] });
    const none = await callApi(token, 'POST', '/links', {
      domain: host,
      destination: DEST,
      template: null,
    });
    expect(none.status).toBe(201);
    expect(none.body.slug).toMatch(RANDOM_SLUG);
    expect(none.body.tags).toEqual([]);
    expect(none.body.expiresAt).toBeNull();
  });

  it('answers unknown_template when the default template vanishes meanwhile', async () => {
    const { token, host } = await setup();
    await callApi(token, 'PATCH', `/domains/${host}`, { defaultTemplate: 'social-linkedin' });
    // the by-id lookup finds nothing, as after a concurrent delete
    const vanishing = {
      prepare: (query: string) =>
        query.includes('AND t.id = ?')
          ? { bind: () => ({ first: async () => null }) }
          : env.DB.prepare(query),
      batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
    } as unknown as D1Database;
    const res = await callApi(
      token,
      'POST',
      '/links',
      { domain: host, destination: DEST },
      { DB: vanishing },
    );
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('unknown_template');
  });

  it('adds nothing from a bare template', async () => {
    const { token, host } = await setup();
    await callApi(token, 'POST', '/templates', { name: 'bare', domain: host });
    const res = await callApi(token, 'POST', '/links', { template: 'bare', destination: DEST });
    expect(res.status).toBe(201);
    expect(res.body.slug).toMatch(RANDOM_SLUG);
    expect(res.body).toMatchObject({ tags: [], utm: NO_UTM, expiresAt: null });
  });

  it('refuses a default expiry past the year 9999', async () => {
    const { token, host } = await setup({ name: 'forever', defaultExpiry: 'P9999Y' });
    const res = await callApi(token, 'POST', '/links', {
      template: 'forever',
      destination: DEST,
      variables: { stem: 'x' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_schedule');
    const late = await callApi(token, 'POST', '/links', {
      template: 'forever',
      destination: DEST,
      slug: 'late',
      startsAt: '2999-01-01T00:00:00.000Z',
    });
    expect(late.body.error.code).toBe('invalid_schedule');
    expect(await linkCount(host)).toBe(0);
  });

  it('refuses malformed variables', async () => {
    const { token } = await setup();
    const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`v${i}`, 'x']));
    for (const variables of [many, { Stem: 'x' }]) {
      const res = await callApi(token, 'POST', '/links', {
        template: 'social-linkedin',
        destination: DEST,
        variables,
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_request');
    }
  });

  it('treats a stored default_expiry that no longer parses as none', async () => {
    const { token } = await setup();
    await env.DB.prepare("UPDATE template SET default_expiry = 'junk' WHERE name = ?")
      .bind('social-linkedin')
      .run();
    const res = await callApi(token, 'POST', '/links', {
      template: 'social-linkedin',
      destination: DEST,
      variables: { stem: 'j' },
    });
    expect(res.status).toBe(201);
    expect(res.body.expiresAt).toBeNull();
  });
});

// A ServiceContext for an in-process caller (as #6 MCP and #7 CSV
// call the services), whose background work is awaited by settle().
function serviceContext(accountId: string): ServiceContext & { settle(): Promise<unknown> } {
  const pending: Array<Promise<unknown>> = [];
  return {
    env,
    accountId,
    actor: { kind: 'api_token', id: 'in-process' },
    now: new Date(),
    waitUntil: (p) => {
      pending.push(p);
    },
    settle: () => Promise.all(pending),
  };
}

describe('create from a template in-process', () => {
  it('reads an undefined-valued key as not given', async () => {
    const { accountId } = await setup();
    const ctx = serviceContext(accountId);
    const input: CreateLinkInput = {
      destination: DEST,
      template: 'social-linkedin',
      variables: { stem: 'undef' },
      utm: { source: undefined, medium: 'mail' },
      expiresAt: undefined,
      ogPassthrough: undefined,
      openGraph: 'skip',
      source: 'created',
    };
    const link = await createLink(ctx, input);
    await ctx.settle();
    expect(link).toMatchObject({
      slug: 'undef-li',
      utm: { source: 'linkedin', medium: 'mail' },
      ogPassthrough: true,
    });
    const gap = Date.parse(link.expiresAt!) - Date.parse(link.createdAt);
    expect(Math.abs(gap - 30 * DAY)).toBeLessThan(5000);
  });

  it('keeps null explicit', async () => {
    const { accountId } = await setup();
    const ctx = serviceContext(accountId);
    const link = await createLink(ctx, {
      destination: DEST,
      template: 'social-linkedin',
      slug: 'nulls',
      utm: { source: null },
      expiresAt: null,
      openGraph: 'skip',
      source: 'created',
    });
    await ctx.settle();
    expect(link).toMatchObject({ utm: { source: null, medium: 'social' }, expiresAt: null });
  });
});

describe('import with a domain default template', () => {
  const imported = (host: string, slug: string, extra: Record<string, unknown> = {}) => ({
    domain: host,
    destination: DEST,
    slug,
    source: 'shortio-import',
    createdAt: '2019-05-01T00:00:00.000Z',
    openGraph: 'skip',
    ...extra,
  });

  async function setupDefault() {
    const account = await setup();
    const set = await callApi(account.token, 'PATCH', `/domains/${account.host}`, {
      defaultTemplate: 'social-linkedin',
    });
    expect(set.status).toBe(200);
    return account;
  }

  it('skips the default template over HTTP, but applies a named one', async () => {
    const { token, host } = await setupDefault();
    const plain = await callApi(token, 'POST', '/links', imported(host, 'old1'));
    expect(plain.status).toBe(201);
    expect(plain.body).toMatchObject({
      slug: 'old1',
      tags: [],
      utm: NO_UTM,
      ogPassthrough: false,
      expiresAt: null,
      source: 'shortio-import',
    });
    const named = await callApi(
      token,
      'POST',
      '/links',
      imported(host, 'old2', { template: 'social-linkedin' }),
    );
    expect(named.status).toBe(201);
    expect(named.body).toMatchObject({
      slug: 'old2',
      tags: ['social'],
      utm: { source: 'linkedin', medium: 'social' },
      ogPassthrough: true,
    });
    expect(named.body.expiresAt).not.toBeNull();
  });

  it('skips the default template in-process, template undefined included', async () => {
    const { accountId, host } = await setupDefault();
    const ctx = serviceContext(accountId);
    const base = {
      domain: host,
      destination: DEST,
      createdAt: '2019-05-01T00:00:00.000Z',
      openGraph: 'skip',
      source: 'shortio-import',
    } as const;
    const absent = await createLink(ctx, { ...base, slug: 'old3' });
    const undef = await createLink(ctx, { ...base, slug: 'old4', template: undefined });
    const named = await createLink(ctx, { ...base, slug: 'old5', template: 'social-linkedin' });
    await ctx.settle();
    for (const link of [absent, undef]) {
      expect(link).toMatchObject({ tags: [], utm: NO_UTM, ogPassthrough: false, expiresAt: null });
    }
    expect(named).toMatchObject({ tags: ['social'], ogPassthrough: true });
  });
});
