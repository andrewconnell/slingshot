import { env, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ACCOUNT_ID } from '../src/auth/identity';
import { createApiToken } from '../src/tokens/store';
import { API_TOKEN_PATTERN, hashApiToken } from '../src/tokens/token';
import { captureLogs } from './helpers/fetch-mock';
import { getMe, ORIGIN, signInWithGitHub } from './helpers/oauth';

const OTHER_ACCOUNT_ID = '00000000-0000-4000-8000-0000000000aa';

// D1 state carries over between tests, so start each from no tokens and
// no second account.
beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM api_token'),
    env.DB.prepare('DELETE FROM account WHERE id = ?').bind(OTHER_ACCOUNT_ID),
  ]);
});

// A second account holding one token.
async function otherAccountToken(): Promise<{ token: string; id: string }> {
  const now = new Date().toISOString();
  await env.DB.prepare("INSERT INTO account (id, name, created_at, updated_at) VALUES (?, 'other', ?, ?)")
    .bind(OTHER_ACCOUNT_ID, now, now)
    .run();
  const { token, summary } = await createApiToken(env.DB, OTHER_ACCOUNT_ID, 'theirs', new Date());
  return { token, id: summary.id };
}

interface Created {
  id: string;
  name: string;
  createdAt: string;
  token: string;
}
interface Listed {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

function call(
  method: string,
  path: string,
  bearer: string,
  init: { body?: string; contentType?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = { Authorization: `Bearer ${bearer}` };
  if (init.contentType !== undefined) {
    headers['Content-Type'] = init.contentType;
  }
  return exports.default.fetch(`${ORIGIN}${path}`, { method, headers, body: init.body });
}

function createToken(bearer: string, name = 'cli'): Promise<Response> {
  return call('POST', '/api/tokens', bearer, {
    body: JSON.stringify({ name }),
    contentType: 'application/json',
  });
}

async function listTokens(bearer: string): Promise<Listed[]> {
  const res = await call('GET', '/api/tokens', bearer);
  expect(res.status).toBe(200);
  return ((await res.json()) as { tokens: Listed[] }).tokens;
}

async function tokenCount(): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM api_token').first<{ n: number }>();
  return row?.n ?? 0;
}

async function expectInvalid(res: Response): Promise<void> {
  expect(res.status).toBe(400);
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  expect(await res.json()).toMatchObject({ error: { code: 'invalid_request' } });
}

// The signed-in account's id (sign-in creates it).
async function oauthToken(): Promise<string> {
  return (await signInWithGitHub(1001)).accessToken;
}

describe('POST /api/tokens', () => {
  it('creates a token that then works as a bearer', async () => {
    const bearer = await oauthToken();
    const res = await createToken(bearer);
    expect(res.status).toBe(201);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const created = (await res.json()) as Created;
    expect(created.token).toMatch(API_TOKEN_PATTERN);
    expect(created.name).toBe('cli');
    expect(Object.keys(created).sort()).toEqual(['createdAt', 'id', 'name', 'token']);

    const me = await getMe(created.token);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ accountId: DEFAULT_ACCOUNT_ID, via: 'api_token' });
  });

  it('ignores extra body fields', async () => {
    const res = await call('POST', '/api/tokens', await oauthToken(), {
      body: '{"name":"x","admin":true}',
      contentType: 'application/json',
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as Created;
    expect(created.name).toBe('x');
    expect(Object.keys(created).sort()).toEqual(['createdAt', 'id', 'name', 'token']);
    expect(await tokenCount()).toBe(1);
  });

  it('trims the name', async () => {
    const res = await createToken(await oauthToken(), '  ci  ');
    expect(((await res.json()) as Created).name).toBe('ci');
  });

  it('lets an API token create and revoke tokens', async () => {
    const first = (await (await createToken(await oauthToken())).json()) as Created;
    const second = (await (await createToken(first.token, 'second')).json()) as Created;
    expect((await getMe(second.token)).status).toBe(200);
    const res = await call('DELETE', `/api/tokens/${first.id}`, second.token);
    expect(res.status).toBe(204);
    expect((await getMe(first.token)).status).toBe(401);
  });

  it.each([
    ['no name', '{}'],
    ['a blank name', '{"name":"   "}'],
    ['a 101-character name', JSON.stringify({ name: 'x'.repeat(101) })],
    ['a non-string name', '{"name":5}'],
  ])('refuses %s', async (_label, body) => {
    const bearer = await oauthToken();
    await expectInvalid(
      await call('POST', '/api/tokens', bearer, { body, contentType: 'application/json' }),
    );
    expect(await tokenCount()).toBe(0);
  });

  it('accepts a 100-character name', async () => {
    const res = await createToken(await oauthToken(), 'x'.repeat(100));
    expect(res.status).toBe(201);
  });

  it('answers 400, not 500, for an unparsable body', async () => {
    const bearer = await oauthToken();
    await expectInvalid(
      await call('POST', '/api/tokens', bearer, { body: '{', contentType: 'application/json' }),
    );
  });

  it('refuses a body that is not declared as JSON, creating nothing', async () => {
    const bearer = await oauthToken();
    await expectInvalid(
      await call('POST', '/api/tokens', bearer, {
        body: '{"name":"cli"}',
        contentType: 'text/plain',
      }),
    );
    expect(await tokenCount()).toBe(0);
  });

  it('refuses a request with no body and no Content-Type', async () => {
    const bearer = await oauthToken();
    await expectInvalid(await call('POST', '/api/tokens', bearer));
    expect(await tokenCount()).toBe(0);
  });
});

describe('GET /api/tokens', () => {
  it('lists the account tokens without the token or its hash', async () => {
    const bearer = await oauthToken();
    const created = (await (await createToken(bearer, 'laptop')).json()) as Created;
    expect((await getMe(created.token)).status).toBe(200);

    const res = await call('GET', '/api/tokens', bearer);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const text = await res.text();
    expect(text).not.toContain(created.token);
    expect(text).not.toContain(await hashApiToken(created.token));
    const listed = (JSON.parse(text) as { tokens: Listed[] }).tokens;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: created.id,
      name: 'laptop',
      createdAt: created.createdAt,
      revokedAt: null,
    });
    expect(listed[0]?.lastUsedAt).not.toBeNull();
  });

  it('never lists another account token', async () => {
    const bearer = await oauthToken();
    const other = await otherAccountToken();
    expect(await listTokens(bearer)).toEqual([]);
    expect((await call('GET', '/api/tokens', other.token)).status).toBe(200);
    expect(await listTokens(other.token)).toHaveLength(1);
  });
});

describe('DELETE /api/tokens/{id}', () => {
  it('revokes a token, and again without error', async () => {
    const bearer = await oauthToken();
    const created = (await (await createToken(bearer)).json()) as Created;
    expect((await getMe(created.token)).status).toBe(200);

    const res = await call('DELETE', `/api/tokens/${created.id}`, bearer);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect((await getMe(created.token)).status).toBe(401);

    const [listed] = await listTokens(bearer);
    expect(listed?.revokedAt).not.toBeNull();
    const revokedAt = listed?.revokedAt;

    expect((await call('DELETE', `/api/tokens/${created.id}`, bearer)).status).toBe(204);
    expect((await listTokens(bearer))[0]?.revokedAt).toBe(revokedAt);
  });

  it('answers 404 for another account token, leaving it valid', async () => {
    const bearer = await oauthToken();
    const other = await otherAccountToken();
    const res = await call('DELETE', `/api/tokens/${other.id}`, bearer);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: { code: 'not_found', message: 'No such token.' },
    });
    expect((await getMe(other.token)).status).toBe(200);
  });

  it('answers 404 for an unknown id', async () => {
    const res = await call('DELETE', `/api/tokens/${crypto.randomUUID()}`, await oauthToken());
    expect(res.status).toBe(404);
  });

  it('answers 400 for an id that is not a uuid', async () => {
    await expectInvalid(await call('DELETE', '/api/tokens/not-a-uuid', await oauthToken()));
  });
});

describe('auth and logs', () => {
  it.each([
    ['POST', '/api/tokens'],
    ['GET', '/api/tokens'],
    ['DELETE', `/api/tokens/${crypto.randomUUID()}`],
  ])('%s %s without a token answers 401', async (method, path) => {
    const res = await exports.default.fetch(`${ORIGIN}${path}`, { method });
    expect(res.status).toBe(401);
  });

  it('logs neither the token nor its hash', async () => {
    const bearer = await oauthToken();
    const logs = captureLogs();
    const created = (await (await createToken(bearer)).json()) as Created;
    await getMe(created.token);
    await listTokens(bearer);
    await call('DELETE', `/api/tokens/${created.id}`, bearer);
    const text = logs.text();
    expect(text).not.toContain(created.token);
    expect(text).not.toContain(await hashApiToken(created.token));
    expect(text).toBe('');
  });
});
