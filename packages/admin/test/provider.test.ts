import {
  GrantType,
  OAuthError,
  type TokenExchangeCallbackOptions,
} from '@cloudflare/workers-oauth-provider';
import { createRoute, z } from '@hono/zod-openapi';
import { createExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { HTTPException } from 'hono/http-exception';
import { describe, expect, it } from 'vitest';
import { createApiApp } from '../src/api/app';
import { DEFAULT_ACCOUNT_ID } from '../src/auth/identity';
import { onTokenExchange } from '../src/provider';
import { createApiToken, revokeApiToken } from '../src/tokens/store';
import { captureLogs } from './helpers/fetch-mock';

const ORIGIN = 'https://example.test';
const RESOURCE_METADATA = `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`;
const MCP_NOT_AVAILABLE = {
  jsonrpc: '2.0',
  error: { code: -32601, message: 'MCP tools are not available yet.' },
  id: null,
};

function get(path: string, token?: string): Promise<Response> {
  return exports.default.fetch(`${ORIGIN}${path}`, {
    headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
  });
}

async function newApiToken(): Promise<{ token: string; id: string }> {
  const now = new Date();
  await env.DB.prepare(
    `INSERT INTO account (id, name, created_at, updated_at) VALUES (?, 'default', ?, ?)
     ON CONFLICT (id) DO NOTHING`,
  )
    .bind(DEFAULT_ACCOUNT_ID, now.toISOString(), now.toISOString())
    .run();
  const { token, summary } = await createApiToken(env.DB, DEFAULT_ACCOUNT_ID, 'cli', now);
  return { token, id: summary.id };
}

describe('discovery', () => {
  it('serves the authorization server metadata', async () => {
    const res = await get('/.well-known/oauth-authorization-server');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      scopes_supported: ['admin'],
      client_id_metadata_document_supported: true,
    });
    expect(body.code_challenge_methods_supported).toContain('S256');
  });

  it('serves the protected resource metadata', async () => {
    const res = await get('/.well-known/oauth-protected-resource');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      resource: ORIGIN,
      authorization_servers: [ORIGIN],
      scopes_supported: ['admin'],
    });
  });
});

describe('client registration', () => {
  it('registers a public client', async () => {
    const res = await exports.default.fetch(`${ORIGIN}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redirect_uris: ['https://client.example/cb'],
        client_name: 'Test',
        token_endpoint_auth_method: 'none',
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { client_id?: unknown };
    expect(typeof body.client_id).toBe('string');
    expect(body.client_id).not.toBe('');
  });
});

describe('protected routes', () => {
  it.each([
    ['GET', '/mcp'],
    ['GET', '/api/me'],
  ])('%s %s without a token answers 401 with the metadata challenge', async (method, path) => {
    const res = await exports.default.fetch(`${ORIGIN}${path}`, { method });
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain(RESOURCE_METADATA);
  });

  it('accepts an API token, then refuses it once revoked', async () => {
    const { token, id } = await newApiToken();
    const ok = await get('/api/me', token);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Cache-Control')).toBe('no-store');
    expect(await ok.json()).toEqual({ accountId: DEFAULT_ACCOUNT_ID, via: 'api_token' });

    expect(await revokeApiToken(env.DB, DEFAULT_ACCOUNT_ID, id, new Date())).toBe(true);
    const refused = await get('/api/me', token);
    expect(refused.status).toBe(401);
    expect(refused.headers.get('WWW-Authenticate')).toContain(RESOURCE_METADATA);
  });

  it.each([
    ['an unknown API token', `slt_${'A'.repeat(43)}`],
    ['a malformed token', 'garbage'],
  ])('refuses %s', async (_label, token) => {
    const res = await get('/api/me', token);
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain(RESOURCE_METADATA);
  });

  it('answers the MCP placeholder after auth', async () => {
    const { token } = await newApiToken();
    const res = await exports.default.fetch(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }),
    });
    expect(res.status).toBe(501);
    expect(await res.json()).toEqual(MCP_NOT_AVAILABLE);
  });

  it('answers 404 not_found for an unknown API route', async () => {
    const { token } = await newApiToken();
    const res = await get('/api/nope', token);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: { code: 'not_found', message: 'No such API route.' },
    });
  });

  it('logs an invalid token request without the token', async () => {
    const logs = captureLogs();
    const token = 'not-a-real-token-6f1c2b';
    expect((await get('/api/me', token)).status).toBe(401);
    expect(logs.text()).toContain('invalid_token');
    expect(logs.text()).not.toContain(token);
  });
});

describe('createApiApp', () => {
  const ctx = {
    props: { v: 1, via: 'api_token', accountId: DEFAULT_ACCOUNT_ID, tokenId: 't1' },
    waitUntil() {},
    passThroughOnException() {},
  } as unknown as ExecutionContext;

  async function errorBody(res: Response): Promise<{ error: { code: string; message: string } }> {
    return (await res.json()) as { error: { code: string; message: string } };
  }

  it('answers 401 without props (requireAuth)', async () => {
    const res = await createApiApp().fetch(
      new Request(`${ORIGIN}/api/me`),
      env,
      createExecutionContext(),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain(RESOURCE_METADATA);
    expect((await errorBody(res)).error.code).toBe('invalid_token');
  });

  it('answers 500 internal_error for a thrown error, logging only its name', async () => {
    const app = createApiApp();
    app.get('/boom', () => {
      throw new TypeError('secret detail');
    });
    const logs = captureLogs();
    const res = await app.fetch(new Request(`${ORIGIN}/api/boom`), env, ctx);
    expect(res.status).toBe(500);
    expect(await errorBody(res)).toEqual({
      error: { code: 'internal_error', message: 'Something went wrong.' },
    });
    expect(logs.text()).toContain('api error');
    expect(logs.text()).toContain('TypeError');
    expect(logs.text()).not.toContain('secret detail');
  });

  it('answers 500 for an HTTPException other than 400', async () => {
    const app = createApiApp();
    app.get('/teapot', () => {
      throw new HTTPException(418);
    });
    captureLogs();
    const res = await app.fetch(new Request(`${ORIGIN}/api/teapot`), env, ctx);
    expect(res.status).toBe(500);
    expect((await errorBody(res)).error.code).toBe('internal_error');
  });

  it('answers 400 invalid_request when a parameter fails validation', async () => {
    const app = createApiApp();
    app.openapi(
      createRoute({
        method: 'get',
        path: '/items/{id}',
        request: { params: z.object({ id: z.uuid() }) },
        responses: { 200: { description: 'ok' } },
      }),
      (c) => c.body(null, 200),
    );
    const res = await app.fetch(new Request(`${ORIGIN}/api/items/not-a-uuid`), env, ctx);
    expect(res.status).toBe(400);
    const body = await errorBody(res);
    expect(body.error.code).toBe('invalid_request');
    expect(body.error.message).not.toBe('');
  });

  describe('a required JSON body', () => {
    function echoApp() {
      const app = createApiApp();
      app.openapi(
        createRoute({
          method: 'post',
          path: '/echo',
          request: {
            body: {
              required: true,
              content: { 'application/json': { schema: z.object({ name: z.string() }) } },
            },
          },
          responses: { 200: { description: 'ok' } },
        }),
        (c) => c.body(null, 200),
      );
      return app;
    }

    function post(contentType: string, body: string): Request {
      return new Request(`${ORIGIN}/api/echo`, {
        method: 'POST',
        headers: { 'Content-Type': contentType },
        body,
      });
    }

    it('answers 400 invalid_request for an unparsable body', async () => {
      const res = await echoApp().fetch(post('application/json', '{'), env, ctx);
      expect(res.status).toBe(400);
      expect(await errorBody(res)).toEqual({
        error: { code: 'invalid_request', message: 'The request body could not be parsed.' },
      });
    });

    it('answers 400 invalid_request for the wrong Content-Type', async () => {
      const res = await echoApp().fetch(post('text/plain', '{"name":"x"}'), env, ctx);
      expect(res.status).toBe(400);
      expect(await errorBody(res)).toEqual({
        error: { code: 'invalid_request', message: 'The request body must be JSON.' },
      });
    });

    it('answers 400 invalid_request for a JSON body that fails the schema', async () => {
      const res = await echoApp().fetch(post('application/json', '{"name":1}'), env, ctx);
      expect(res.status).toBe(400);
      const body = await errorBody(res);
      expect(body.error.code).toBe('invalid_request');
      expect(body.error.message).not.toBe('The request body could not be parsed.');
    });

    it('accepts a valid body', async () => {
      const res = await echoApp().fetch(post('application/json', '{"name":"x"}'), env, ctx);
      expect(res.status).toBe(200);
    });
  });
});

describe('onTokenExchange', () => {
  const oauthProps = (identityKey: string) => ({
    v: 1,
    via: 'oauth',
    accountId: DEFAULT_ACCOUNT_ID,
    identityId: 'ident-1',
    identityKey,
  });

  function options(
    grantType: GrantType,
    props: unknown,
    overrides: Partial<Env> = {},
  ): TokenExchangeCallbackOptions<Env> {
    return {
      grantType,
      clientId: 'client-1',
      subjectClientId: 'client-1',
      userId: 'user-1',
      grantId: 'grant-1',
      scope: ['admin'],
      requestedScope: ['admin'],
      resource: ORIGIN,
      props,
      env: { ...env, ...overrides },
    };
  }

  function thrown(call: () => void): OAuthError {
    try {
      call();
    } catch (error) {
      expect(error).toBeInstanceOf(OAuthError);
      return error as OAuthError;
    }
    throw new Error('expected an OAuthError');
  }

  it('lets an allowed identity refresh', () => {
    expect(
      onTokenExchange(options(GrantType.REFRESH_TOKEN, oauthProps('github:1001'))),
    ).toBeUndefined();
  });

  it('refuses a refresh by an identity no longer allowed', () => {
    const error = thrown(() =>
      onTokenExchange(options(GrantType.REFRESH_TOKEN, oauthProps('github:2002'))),
    );
    expect(error.code).toBe('invalid_grant');
    expect(error.description).toBe('This identity is no longer allowed to sign in.');
  });

  it.each([
    ['empty props', {}],
    ['API-token props', { v: 1, via: 'api_token', accountId: DEFAULT_ACCOUNT_ID, tokenId: 't1' }],
  ])('refuses a refresh with %s', (_label, props) => {
    const error = thrown(() => onTokenExchange(options(GrantType.REFRESH_TOKEN, props)));
    expect(error.code).toBe('invalid_grant');
    expect(error.description).toBe('Sign in again.');
  });

  it('answers server_error 500 when the allow-list is invalid', () => {
    captureLogs();
    const error = thrown(() =>
      onTokenExchange(
        options(GrantType.REFRESH_TOKEN, oauthProps('github:1001'), {
          CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES: 'github:x',
        }),
      ),
    );
    expect(error.code).toBe('server_error');
    expect(error.options.statusCode).toBe(500);
  });

  it('leaves other grants alone', () => {
    expect(
      onTokenExchange(options(GrantType.AUTHORIZATION_CODE, oauthProps('github:2002'))),
    ).toBeUndefined();
  });
});
