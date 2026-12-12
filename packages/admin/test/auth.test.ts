import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { guardApi } from '../src/auth/guard';
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { DEFAULT_ACCOUNT_ID, ensureIdentity } from '../src/auth/identity';
import { oauthApi } from '../src/auth/oauth-api';
import { parseAuthProps, type AuthProps } from '../src/auth/props';
import { GRANTED_SCOPES } from '../src/auth/scopes';
import { apiError, unauthorized } from '../src/http';

const NOW = new Date('2026-12-12T00:00:00.000Z');
const WWW_AUTHENTICATE =
  'Bearer error="invalid_token", resource_metadata="https://example.test/.well-known/oauth-protected-resource"';

describe('GRANTED_SCOPES', () => {
  it('is the frozen scope list', () => {
    expect(GRANTED_SCOPES).toEqual(['admin']);
    expect(Object.isFrozen(GRANTED_SCOPES)).toBe(true);
  });
});

describe('apiError', () => {
  it('builds the JSON envelope', async () => {
    const response = apiError('x_code', 'X message.', 418);
    expect(response.status).toBe(418);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Content-Type')).toMatch(/^application\/json/);
    expect(await response.json()).toEqual({ error: { code: 'x_code', message: 'X message.' } });
  });

  it('adds extra headers', () => {
    const response = apiError('x_code', 'X message.', 418, { 'X-Test': '1' });
    expect(response.headers.get('X-Test')).toBe('1');
  });
});

describe('unauthorized', () => {
  it('answers 401 with the invalid_token challenge', async () => {
    const response = unauthorized('https://example.test');
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBe(WWW_AUTHENTICATE);
    expect(await response.json()).toEqual({
      error: { code: 'invalid_token', message: 'Sign in again or use a valid API token.' },
    });
  });
});

describe('parseAuthProps', () => {
  const oauth = {
    v: 1,
    via: 'oauth',
    accountId: 'a',
    identityId: 'i',
    identityKey: 'github:1001',
  };
  const apiToken = { v: 1, via: 'api_token', accountId: 'a', tokenId: 't' };

  it('accepts both shapes', () => {
    expect(parseAuthProps(oauth)).toEqual(oauth);
    expect(parseAuthProps(apiToken)).toEqual(apiToken);
  });

  it('drops extra keys', () => {
    const parsed = parseAuthProps({ ...oauth, extra: 'x' });
    expect(parsed).toEqual(oauth);
    expect(parsed).not.toHaveProperty('extra');
  });

  function without(record: Record<string, unknown>, key: string): Record<string, unknown> {
    const copy = { ...record };
    delete copy[key];
    return copy;
  }

  it.each([
    ['null', null],
    ['a string', 'x'],
    ['an empty object', {}],
    ['v 2', { ...oauth, v: 2 }],
    ['an unknown via', { ...oauth, via: 'cookie' }],
    ['a missing identityKey', { ...oauth, identityKey: undefined }],
    ['an empty accountId', { ...apiToken, accountId: '' }],
    ['a missing tokenId', { ...apiToken, tokenId: undefined }],
    ['an empty identityId', { ...oauth, identityId: '' }],
    ['an absent identityKey', without(oauth, 'identityKey')],
    ['an absent tokenId', without(apiToken, 'tokenId')],
    ['an absent v', without(apiToken, 'v')],
    ['an absent via', without(oauth, 'via')],
    ['inherited keys', Object.create(oauth)],
  ])('rejects %s', (_label, value) => {
    expect(parseAuthProps(value)).toBeNull();
  });
});

describe('ensureIdentity', () => {
  it('is idempotent and keeps one default account', async () => {
    const first = await ensureIdentity(env.DB, 'github', '1001', NOW);
    const second = await ensureIdentity(env.DB, 'github', '1001', NOW);
    expect(second).toEqual(first);
    expect(first.accountId).toBe(DEFAULT_ACCOUNT_ID);
    const accounts = await env.DB.prepare('SELECT id FROM account WHERE id = ?')
      .bind(DEFAULT_ACCOUNT_ID)
      .all();
    expect(accounts.results).toHaveLength(1);
  });

  it('gives a Microsoft subject its own identity in the same account', async () => {
    const github = await ensureIdentity(env.DB, 'github', '1001', NOW);
    const microsoft = await ensureIdentity(env.DB, 'microsoft', 'tid/oid', NOW);
    expect(microsoft.identityId).not.toBe(github.identityId);
    expect(microsoft.accountId).toBe(DEFAULT_ACCOUNT_ID);
  });

  describe('row narrowing', () => {
    function stubDb(results: unknown[]): D1Database {
      return {
        prepare: () => ({ bind: () => ({}) }),
        batch: async () => [{}, {}, { results }],
      } as unknown as D1Database;
    }
    const message = /^identity row has an unexpected shape$/;

    it('rejects a missing row', async () => {
      await expect(ensureIdentity(stubDb([]), 'github', '1', NOW)).rejects.toThrowError(message);
    });

    it('rejects a non-object row', async () => {
      await expect(ensureIdentity(stubDb([null]), 'github', '1', NOW)).rejects.toThrowError(
        message,
      );
    });

    it('rejects a column of the wrong type', async () => {
      await expect(
        ensureIdentity(stubDb([{ id: 1, account_id: 'a' }]), 'github', '1', NOW),
      ).rejects.toThrowError(message);
      await expect(
        ensureIdentity(stubDb([{ id: 'i', account_id: 2 }]), 'github', '1', NOW),
      ).rejects.toThrowError(message);
    });
  });
});

describe('oauthApi', () => {
  it('throws when the request did not come through OAuthProvider', () => {
    expect(() => oauthApi({} as Env)).toThrowError(
      /^OAUTH_PROVIDER is missing: the request did not come through OAuthProvider$/,
    );
  });

  it('returns the helpers', () => {
    const helpers = {} as OAuthHelpers;
    expect(oauthApi({ OAUTH_PROVIDER: helpers } as unknown as Env)).toBe(helpers);
  });
});

describe('guardApi', () => {
  const oauthProps = (identityKey: string): AuthProps => ({
    v: 1,
    via: 'oauth',
    accountId: 'a',
    identityId: 'ident-1',
    identityKey,
  });
  const apiTokenProps: AuthProps = { v: 1, via: 'api_token', accountId: 'a', tokenId: 't' };

  function setup(props: unknown, overrides: Record<string, unknown> = {}) {
    const revoked: Array<[string, string]> = [];
    const pages = [{ items: [{ id: 'g1' }], cursor: 'c' }, { items: [{ id: 'g2' }] }];
    const cursors: Array<string | undefined> = [];
    const fake = {
      async listUserGrants(_userId: string, options?: { cursor?: string }) {
        cursors.push(options?.cursor);
        return pages[cursors.length - 1]!;
      },
      async revokeGrant(grantId: string, userId: string) {
        revoked.push([grantId, userId]);
      },
    };
    let calls = 0;
    const handler = {
      fetch() {
        calls += 1;
        return new Response('ok');
      },
    };
    const ctx = { props, waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const guarded = guardApi(handler);
    const run = () =>
      guarded.fetch(
        new Request('https://example.test/api/x'),
        { ...env, OAUTH_PROVIDER: fake, ...overrides } as unknown as Env,
        ctx,
      );
    return { run, revoked, cursors, calls: () => calls };
  }

  it('passes an API token through without revoking', async () => {
    const t = setup(apiTokenProps);
    const response = await t.run();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
    expect(t.revoked).toEqual([]);
  });

  it('passes an allowed identity through', async () => {
    const t = setup(oauthProps('github:1001'));
    expect((await t.run()).status).toBe(200);
    expect(t.revoked).toEqual([]);
  });

  it('revokes every grant of a denied identity and answers 401', async () => {
    const t = setup(oauthProps('github:2002'));
    const response = await t.run();
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBe(WWW_AUTHENTICATE);
    expect(t.revoked).toEqual([
      ['g1', 'ident-1'],
      ['g2', 'ident-1'],
    ]);
    expect(t.cursors).toEqual([undefined, 'c']);
    expect(t.calls()).toBe(0);
  });

  it('answers 401 without props', async () => {
    const t = setup(undefined);
    const response = await t.run();
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBe(WWW_AUTHENTICATE);
    expect(await response.json()).toEqual({
      error: { code: 'invalid_token', message: 'Sign in again or use a valid API token.' },
    });
    expect(t.calls()).toBe(0);
  });

  it('answers 500 when the allow-list is invalid', async () => {
    const t = setup(oauthProps('github:1001'), {
      CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES: 'github:x',
    });
    const response = await t.run();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'server_misconfigured', message: 'The sign-in allow-list is invalid.' },
    });
    expect(t.calls()).toBe(0);
    expect(t.revoked).toEqual([]);
  });
});
