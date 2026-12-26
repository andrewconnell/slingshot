import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { Session } from '../src/slingshot/credentials.ts';
import {
  OAuthRequestError,
  REGISTERED_REDIRECT,
  authorizeUrl,
  createPkce,
  exchangeCode,
  refreshSession,
  registerClient,
  revokeSession,
} from '../src/slingshot/oauth.ts';
import { testDeps } from './helpers/deps.ts';
import { fakeFetch, jsonReply, type RecordedCall, type Reply } from './helpers/fetch.ts';

const ORIGIN = 'https://links.example.com';
const REGISTER = `POST ${ORIGIN}/oauth/register`;
const TOKEN = `POST ${ORIGIN}/oauth/token`;
const SHAPE = 'The API sent an answer in an unexpected shape.';

const CODE = {
  clientId: 'client-1',
  redirectUri: 'http://127.0.0.1:53123/callback',
  code: 'secret-code',
  verifier: 'secret-verifier',
};
const SESSION: Session = {
  clientId: 'client-1',
  accessToken: 'secret-access',
  refreshToken: 'secret-refresh',
  expiresAt: '2026-12-12T00:00:00.000Z',
};
const SECRETS = [CODE.code, CODE.verifier, SESSION.accessToken, SESSION.refreshToken];
const TOKENS = {
  access_token: 'new-access',
  refresh_token: 'new-refresh',
  token_type: 'bearer',
  expires_in: 3600,
};

function setup(route: string, reply: Reply | Reply[]) {
  const { fetch, calls } = fakeFetch({ [route]: reply });
  return { deps: testDeps({ fetch }), calls };
}

function form(call: RecordedCall | undefined): Record<string, string> {
  expect(call?.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
  return Object.fromEntries(new URLSearchParams(call?.body ?? ''));
}

async function failure(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error as Error,
  );
}

describe('registerClient', () => {
  it('registers a public client', async () => {
    const { deps, calls } = setup(REGISTER, jsonReply(201, { client_id: 'client-1' }));
    expect(await registerClient(deps, ORIGIN)).toBe('client-1');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({
      client_name: 'Slingshot CLI',
      redirect_uris: [REGISTERED_REDIRECT],
      token_endpoint_auth_method: 'none',
    });
    expect(REGISTERED_REDIRECT).toBe('http://127.0.0.1/callback');
  });

  it.each([{}, { client_id: 1 }, []])('refuses the answer %j', async (body) => {
    const { deps } = setup(REGISTER, jsonReply(201, body));
    await expect(registerClient(deps, ORIGIN)).rejects.toThrow(SHAPE);
  });

  it('reports a refusal by its code', async () => {
    const { deps } = setup(REGISTER, jsonReply(400, { error: 'invalid_client_metadata' }));
    await expect(registerClient(deps, ORIGIN)).rejects.toMatchObject({
      code: 'invalid_client_metadata',
    });
  });
});

describe('authorizeUrl', () => {
  it('builds the authorize URL', () => {
    const url = new URL(
      authorizeUrl(ORIGIN, {
        clientId: 'client-1',
        redirectUri: CODE.redirectUri,
        state: 'state-1',
        challenge: 'challenge-1',
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(`${ORIGIN}/authorize`);
    expect([...url.searchParams]).toEqual([
      ['response_type', 'code'],
      ['client_id', 'client-1'],
      ['redirect_uri', CODE.redirectUri],
      ['state', 'state-1'],
      ['code_challenge', 'challenge-1'],
      ['code_challenge_method', 'S256'],
      ['scope', 'admin'],
      ['resource', ORIGIN],
    ]);
  });
});

describe('createPkce', () => {
  it('makes a PKCE pair', () => {
    const first = createPkce();
    expect(first.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.challenge).toBe(
      createHash('sha256').update(first.verifier).digest('base64url'),
    );
    expect(createPkce().verifier).not.toBe(first.verifier);
  });
});

describe('exchangeCode', () => {
  it('exchanges a code', async () => {
    const { deps, calls } = setup(TOKEN, jsonReply(200, TOKENS));
    expect(await exchangeCode(deps, ORIGIN, CODE)).toEqual({
      clientId: 'client-1',
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresAt: '2026-12-12T01:00:00.000Z',
    });
    expect(form(calls[0])).toEqual({
      grant_type: 'authorization_code',
      code: CODE.code,
      client_id: CODE.clientId,
      redirect_uri: CODE.redirectUri,
      code_verifier: CODE.verifier,
    });
  });

  it.each([429, 500])('sends the code once, even on a %i', async (status) => {
    const { deps, calls } = setup(TOKEN, jsonReply(status, {}));
    await expect(exchangeCode(deps, ORIGIN, CODE)).rejects.toThrow(String(status));
    expect(calls).toHaveLength(1);
  });
});

describe('refreshSession', () => {
  it('refreshes', async () => {
    const { deps, calls } = setup(TOKEN, jsonReply(200, TOKENS));
    expect(await refreshSession(deps, ORIGIN, SESSION)).toEqual({
      clientId: 'client-1',
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresAt: '2026-12-12T01:00:00.000Z',
    });
    expect(form(calls[0])).toEqual({
      grant_type: 'refresh_token',
      refresh_token: SESSION.refreshToken,
      client_id: 'client-1',
    });
  });

  it('retries a server error', async () => {
    const { deps, calls } = setup(TOKEN, [jsonReply(500, {}), jsonReply(200, TOKENS)]);
    await refreshSession(deps, ORIGIN, SESSION);
    expect(calls).toHaveLength(2);
  });

  it('reports an OAuth error by its code', async () => {
    const { deps } = setup(
      TOKEN,
      jsonReply(400, { error: 'invalid_grant', error_description: 'x-description' }),
    );
    const error = await failure(refreshSession(deps, ORIGIN, SESSION));
    expect(error).toBeInstanceOf(OAuthRequestError);
    expect(error).toMatchObject({ code: 'invalid_grant' });
    expect(error.message).toContain('invalid_grant');
    expect(error.message).not.toContain('x-description');
  });

  it.each([
    ['no refresh token', { ...TOKENS, refresh_token: undefined }],
    ['no access token', { ...TOKENS, access_token: undefined }],
    ['a text expires_in', { ...TOKENS, expires_in: '3600' }],
    ['an expires_in past any date', { ...TOKENS, expires_in: 1e300 }],
    ['a list', []],
  ])('refuses an answer with %s', async (_label, body) => {
    const { deps } = setup(TOKEN, jsonReply(200, body));
    await expect(refreshSession(deps, ORIGIN, SESSION)).rejects.toThrow(SHAPE);
  });
});

describe('revokeSession', () => {
  it('revokes', async () => {
    const { deps, calls } = setup(TOKEN, new Response(null, { status: 200 }));
    await revokeSession(deps, ORIGIN, SESSION);
    expect(form(calls[0])).toEqual({
      token: SESSION.refreshToken,
      token_type_hint: 'refresh_token',
      client_id: 'client-1',
    });
  });

  it.each([
    ['a JSON', jsonReply(400, { error: 'invalid_request' }), 'invalid_request'],
    ['a text', new Response('no', { status: 400 }), 'unknown_error'],
  ])('rejects %s refusal', async (_label, reply, code) => {
    const { deps } = setup(TOKEN, reply);
    await expect(revokeSession(deps, ORIGIN, SESSION)).rejects.toMatchObject({ code });
  });
});

describe('secrets', () => {
  const calls: [string, (deps: ReturnType<typeof testDeps>) => Promise<unknown>][] = [
    ['exchangeCode', (deps) => exchangeCode(deps, ORIGIN, CODE)],
    ['refreshSession', (deps) => refreshSession(deps, ORIGIN, SESSION)],
    ['revokeSession', (deps) => revokeSession(deps, ORIGIN, SESSION)],
  ];
  const echo = SECRETS.join(' ');
  const replies: [string, Reply][] = [
    ['an echoing 400', jsonReply(400, { error: echo, error_description: echo })],
    ['an echoing 500', jsonReply(500, { error: echo })],
    ['an echoing non-JSON answer', new Response(echo, { status: 400 })],
    ['an echoing 429', new Response(echo, { status: 429 })],
    [
      'an echoing network failure',
      () => {
        throw new TypeError(echo);
      },
    ],
  ];

  describe.each(calls)('%s', (_name, call) => {
    it.each(replies)('never puts a token in an error for %s', async (_label, reply) => {
      const { deps } = setup(TOKEN, reply);
      const error = await failure(call(deps));
      // everything a printed error could show, causes included
      const shown = inspect(error, { depth: 10 });
      for (const secret of SECRETS) expect(shown).not.toContain(secret);
    });
  });

  it('refuses to follow a redirect on every request', async () => {
    const inits: (RequestInit | undefined)[] = [];
    const deps = testDeps({
      fetch: (_input, init) => {
        inits.push(init);
        return Promise.resolve(jsonReply(200, { ...TOKENS, client_id: 'client-1' }));
      },
    });
    await registerClient(deps, ORIGIN);
    await exchangeCode(deps, ORIGIN, CODE);
    await refreshSession(deps, ORIGIN, SESSION);
    await revokeSession(deps, ORIGIN, SESSION);
    expect(inits.map((init) => init?.redirect)).toEqual(['error', 'error', 'error', 'error']);
  });
});
