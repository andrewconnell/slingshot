import { createExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ACCOUNT_ID } from '../src/auth/identity';
import worker from '../src/index';
import { captureLogs, mockFetch } from './helpers/fetch-mock';
import {
  MSA_OID,
  MSA_TENANT,
  microsoftKeys,
  msClaims,
  WORK_OID,
  WORK_TENANT,
} from './helpers/microsoft';
import {
  authorizeUrl,
  callback,
  chooseProvider,
  clientCode,
  clientPkce,
  CookieJar,
  exchangeCode,
  getMe,
  GITHUB_TOKEN_ROUTE,
  GITHUB_USER_ROUTE,
  MICROSOFT_KEYS_ROUTE,
  MICROSOFT_TOKEN_ROUTE,
  mockGitHub,
  ORIGIN,
  postConsent,
  refresh,
  registerClient,
  signInWithGitHub,
  signInWithMicrosoft,
  startSignIn,
  UPSTREAM_CODE,
  type Client,
  type Provider,
} from './helpers/oauth';

const ALLOW_LIST_SETTING = 'CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES';

// Register, consent and choose a provider: the browser is now at the
// provider, holding the upstream state cookie.
async function atProvider(provider: Provider): Promise<{
  jar: CookieJar;
  client: Client;
  verifier: string;
  state: string;
  location: URL;
}> {
  const jar = new CookieJar();
  const client = await registerClient();
  const pkce = await clientPkce();
  const { handle } = await startSignIn(jar, client, pkce.challenge);
  const { res, state } = await chooseProvider(jar, handle, provider);
  expect(res.status).toBe(302);
  return {
    jar,
    client,
    verifier: pkce.verifier,
    state,
    location: new URL(res.headers.get('Location') ?? ''),
  };
}

// The default export with a caller-chosen env (same OAUTH_KV and DB,
// so states and grants are found).
async function fetchWithEnv(req: Request, overrides: Partial<Env>): Promise<Response> {
  return worker.fetch(
    req as Parameters<typeof worker.fetch>[0],
    { ...env, ...overrides },
    createExecutionContext(),
  );
}

function callbackWithEnv(
  jar: CookieJar,
  provider: Provider,
  state: string,
  overrides: Partial<Env>,
): Promise<Response> {
  const url = `${ORIGIN}/oauth/callback/${provider}?code=${UPSTREAM_CODE[provider]}&state=${state}`;
  return fetchWithEnv(new Request(url, { headers: { Cookie: jar.header() } }), overrides);
}

function location(res: Response): URL {
  return new URL(res.headers.get('Location') ?? '');
}

async function identityRows(subject: string): Promise<number> {
  const row = await env.DB.prepare('SELECT count(*) AS n FROM identity WHERE subject = ?')
    .bind(subject)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

describe('GitHub sign-in', () => {
  it('signs in, logging none of the secrets', async () => {
    const logs = captureLogs();
    let upstreamVerifier = '';
    mockFetch({
      [GITHUB_TOKEN_ROUTE]: async (req) => {
        upstreamVerifier = (await req.formData()).get('code_verifier')?.toString() ?? '';
        return Response.json({ access_token: 'gho_x', token_type: 'bearer' });
      },
      [GITHUB_USER_ROUTE]: () => Response.json({ id: 1001, login: 'octocat' }),
    });
    const { jar, client, verifier, state, location: provider } = await atProvider('github');

    expect(provider.href.startsWith('https://github.com/login/oauth/authorize?')).toBe(true);
    expect(provider.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/oauth/callback/github`);
    expect(provider.searchParams.get('code_challenge_method')).toBe('S256');

    const back = await callback(jar, 'github', { code: UPSTREAM_CODE.github, state });
    expect(back.status).toBe(302);
    const redirect = location(back);
    expect(`${redirect.origin}${redirect.pathname}`).toBe('https://client.example/cb');
    expect(redirect.searchParams.get('code')).not.toBeNull();
    expect(redirect.searchParams.get('state')).toBe('client-state');

    const session = await exchangeCode(client, clientCode(back), verifier);
    const me = await getMe(session.accessToken);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ accountId: DEFAULT_ACCOUNT_ID, via: 'oauth' });

    expect(upstreamVerifier).not.toBe('');
    expect(logs.text()).toBe('');
  });

  it('refuses an identity not on the allow-list with its key, writing no identity', async () => {
    mockGitHub(2002);
    const { jar, state } = await atProvider('github');
    const res = await callback(jar, 'github', { code: UPSTREAM_CODE.github, state });
    expect(res.status).toBe(403);
    expect(res.headers.get('Location')).toBeNull();
    const page = await res.text();
    expect(page).toContain('This account is not allowed to sign in.');
    expect(page).toContain('<code>github:2002</code>');
    expect(page).toContain(ALLOW_LIST_SETTING);
    expect(await identityRows('2002')).toBe(0);
  });

  it('sends the client access_denied when the GitHub code is refused', async () => {
    mockFetch({
      [GITHUB_TOKEN_ROUTE]: () => Response.json({ error: 'bad_verification_code' }),
    });
    const { jar, state } = await atProvider('github');
    const logs = captureLogs();
    const res = await callback(jar, 'github', { code: UPSTREAM_CODE.github, state });
    expect(res.status).toBe(302);
    const redirect = location(res);
    expect(redirect.searchParams.get('error')).toBe('access_denied');
    expect(redirect.searchParams.get('error_description')).toBe('Sign-in with GitHub failed.');
    expect(redirect.searchParams.get('state')).toBe('client-state');
    expect(logs.text()).toBe('upstream sign-in failed github token: no access token');
  });
});

describe('Microsoft sign-in', () => {
  it.each([
    ['a personal account', MSA_TENANT, MSA_OID],
    ['a work account', WORK_TENANT, WORK_OID],
  ])('signs in with %s', async (_label, tid, oid) => {
    const session = await signInWithMicrosoft(tid, oid);
    const me = await getMe(session.accessToken);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ accountId: DEFAULT_ACCOUNT_ID, via: 'oauth' });
  });

  it('sends the user to Microsoft with a nonce', async () => {
    const { location: provider } = await atProvider('microsoft');
    expect(
      provider.href.startsWith('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?'),
    ).toBe(true);
    expect(provider.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/oauth/callback/microsoft`);
    expect(provider.searchParams.get('scope')).toBe('openid profile');
    expect(provider.searchParams.get('nonce')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(provider.searchParams.get('prompt')).toBe('select_account');
  });

  it('sends the client access_denied when the Microsoft code is refused', async () => {
    mockFetch({
      [MICROSOFT_TOKEN_ROUTE]: () => Response.json({ error: 'invalid_grant' }, { status: 400 }),
    });
    const { jar, state } = await atProvider('microsoft');
    const res = await callback(jar, 'microsoft', { code: UPSTREAM_CODE.microsoft, state });
    expect(res.status).toBe(302);
    const redirect = location(res);
    expect(redirect.searchParams.get('error')).toBe('access_denied');
    expect(redirect.searchParams.get('error_description')).toBe('Sign-in with Microsoft failed.');
  });
});

describe('consent', () => {
  it('sends the client access_denied on Deny', async () => {
    const jar = new CookieJar();
    const client = await registerClient();
    const { handle } = await startSignIn(jar, client, (await clientPkce()).challenge);
    const res = await postConsent(jar, { handle, decision: 'deny' });
    expect(res.status).toBe(302);
    const redirect = location(res);
    expect(`${redirect.origin}${redirect.pathname}`).toBe('https://client.example/cb');
    expect(redirect.searchParams.get('error')).toBe('access_denied');
    expect(redirect.searchParams.get('state')).toBe('client-state');
  });

  it('refuses a provider other than GitHub or Microsoft', async () => {
    const jar = new CookieJar();
    const client = await registerClient();
    const { handle } = await startSignIn(jar, client, (await clientPkce()).challenge);
    const res = await postConsent(jar, { handle, provider: 'gitlab' });
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
    expect(await res.text()).toContain('Choose GitHub or Microsoft.');
  });

  it('refuses an unknown handle', async () => {
    const res = await postConsent(new CookieJar(), { handle: 'unknown', provider: 'github' });
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
  });

  it.each([
    ['approve with GitHub', { provider: 'github' }],
    ['approve with Microsoft', { provider: 'microsoft' }],
    ['deny', { decision: 'deny' }],
  ])('refuses to %s from a browser without the consent cookie', async (_label, fields) => {
    const client = await registerClient();
    const { handle } = await startSignIn(new CookieJar(), client, (await clientPkce()).challenge);
    const res = await postConsent(new CookieJar(), { handle, ...fields });
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
    expect(await res.text()).toContain('not started in this browser');
  });

  it('refuses to approve with a consent cookie of the right name but a wrong value', async () => {
    const jar = new CookieJar();
    const client = await registerClient();
    const { handle, res } = await startSignIn(jar, client, (await clientPkce()).challenge);
    const name = /^([^=]+)=/.exec(res.headers.getSetCookie()[0] ?? '')?.[1] ?? '';
    expect(name).toMatch(/^__Host-oauth-consent-/);
    const forged = await exports.default.fetch(
      new Request(`${ORIGIN}/authorize`, {
        method: 'POST',
        headers: { Cookie: `${name}=forged` },
        body: new URLSearchParams({ handle, provider: 'github' }),
        redirect: 'manual',
      }),
    );
    expect(forged.status).toBe(400);
    expect(forged.headers.get('Location')).toBeNull();
    expect(await forged.text()).toContain('not started in this browser');
  });

  it('sets the consent cookie HttpOnly, Secure, SameSite=Lax and short-lived', async () => {
    const client = await registerClient();
    const { res } = await startSignIn(new CookieJar(), client, (await clientPkce()).challenge);
    const [cookie] = res.headers.getSetCookie();
    expect(cookie).toMatch(/^__Host-oauth-consent-/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Max-Age=600');
  });
});

describe('callback', () => {
  it('sends the client access_denied when the provider returned an error', async () => {
    const { jar, state } = await atProvider('github');
    const res = await callback(jar, 'github', { error: 'access_denied', state });
    expect(res.status).toBe(302);
    const redirect = location(res);
    expect(`${redirect.origin}${redirect.pathname}`).toBe('https://client.example/cb');
    expect(redirect.searchParams.get('error')).toBe('access_denied');
    expect(redirect.searchParams.get('state')).toBe('client-state');
  });

  it('refuses a callback from a browser without the state cookie', async () => {
    const { state } = await atProvider('github');
    const res = await callback(new CookieJar(), 'github', { code: UPSTREAM_CODE.github, state });
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
  });

  it('refuses a replayed callback', async () => {
    mockGitHub(1001);
    const { jar, state } = await atProvider('github');
    const cookie = jar.header();
    const first = await callback(jar, 'github', { code: UPSTREAM_CODE.github, state });
    expect(first.status).toBe(302);
    const replay = await exports.default.fetch(
      `${ORIGIN}/oauth/callback/github?code=${UPSTREAM_CODE.github}&state=${state}`,
      { headers: { Cookie: cookie } },
    );
    expect(replay.status).toBe(400);
    expect(replay.headers.get('Location')).toBeNull();
  });

  it('refuses a GitHub state at the Microsoft callback', async () => {
    const { jar, state } = await atProvider('github');
    const res = await callback(jar, 'microsoft', { code: UPSTREAM_CODE.microsoft, state });
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
    expect(await res.text()).toContain('does not match the provider that answered');
  });

  it('refuses a callback with neither code nor error', async () => {
    const { jar, state } = await atProvider('github');
    const res = await callback(jar, 'github', { state });
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
  });

  it('sets the state cookie HttpOnly, Secure, SameSite=Lax and short-lived, then clears it', async () => {
    const jar = new CookieJar();
    const client = await registerClient();
    const { handle } = await startSignIn(jar, client, (await clientPkce()).challenge);
    const { res, state } = await chooseProvider(jar, handle, 'github');
    const upstream = res.headers.getSetCookie().find((c) => c.startsWith('__Host-oauth-upstream-'));
    expect(upstream).toContain('HttpOnly');
    expect(upstream).toContain('Secure');
    expect(upstream).toContain('SameSite=Lax');
    expect(upstream).toContain('Max-Age=600');

    const back = await callback(jar, 'github', { error: 'access_denied', state });
    expect(back.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^__Host-oauth-upstream-[0-9a-f]+=; .*Max-Age=0$/),
    ]);
  });

  it('answers 404 for an unknown provider', async () => {
    const res = await exports.default.fetch(`${ORIGIN}/oauth/callback/gitlab?code=x&state=y`);
    expect(res.status).toBe(404);
  });
});

describe('Client ID Metadata Document clients', () => {
  function cimdAuthorize(clientId: string, redirectUri: string, challenge: string): Promise<Response> {
    return exports.default.fetch(authorizeUrl({ clientId, redirectUri }, challenge));
  }

  it('shows the verified domain on the consent page', async () => {
    const clientId = 'https://app.example/oauth/client.json';
    mockFetch({
      [`GET ${clientId}`]: () =>
        Response.json({
          client_id: clientId,
          client_name: 'CIMD App',
          redirect_uris: ['https://app.example/cb'],
          token_endpoint_auth_method: 'none',
        }),
    });
    const res = await cimdAuthorize(clientId, 'https://app.example/cb', (await clientPkce()).challenge);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain('CIMD App');
    expect(page).toContain('Published by');
    expect(page).toContain('app.example');
    expect(page).not.toContain('registered itself');
  });

  it('renders a local error when the document cannot be fetched', async () => {
    const clientId = 'https://broken.example/oauth/client.json';
    mockFetch({ [`GET ${clientId}`]: () => new Response('nope', { status: 404 }) });
    const res = await cimdAuthorize(clientId, 'https://broken.example/cb', (await clientPkce()).challenge);
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
    expect(await res.text()).toContain('This app could not be verified.');
  });
});

describe('authorization request errors', () => {
  async function authorize(params: Record<string, string>): Promise<Response> {
    const url = new URL(`${ORIGIN}/authorize`);
    url.search = new URLSearchParams({
      response_type: 'code',
      redirect_uri: 'https://client.example/cb',
      state: 'client-state',
      code_challenge: (await clientPkce()).challenge,
      code_challenge_method: 'S256',
      scope: 'admin',
      resource: ORIGIN,
      ...params,
    }).toString();
    return exports.default.fetch(url.href, { redirect: 'manual' });
  }

  it('renders a local error for an unknown client', async () => {
    const res = await authorize({ client_id: 'unknown-client' });
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
  });

  it('never redirects to an unregistered redirect URI', async () => {
    const { clientId } = await registerClient();
    const res = await authorize({ client_id: clientId, redirect_uri: 'https://evil.example/cb' });
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
  });

  // Open registration means anyone can register any redirect URI, so
  // a registered URI is not a trusted one (RFC 9700 4.11.2). No error
  // redirects before the person has acted on the consent page.
  describe('never redirects to a registered but attacker-chosen URI', () => {
    const ATTACKER_URI = 'https://evil.example/x';

    async function registerAttacker(): Promise<string> {
      const res = await exports.default.fetch(`${ORIGIN}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: [ATTACKER_URI],
          client_name: 'Attacker',
          token_endpoint_auth_method: 'none',
        }),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { client_id: string }).client_id;
    }

    it.each([
      ['an unsupported response type', { response_type: 'token' }],
      ['a missing PKCE challenge', { code_challenge: '', code_challenge_method: '' }],
      ['an unknown resource', { resource: 'https://other.example' }],
    ])('renders a local 400 for %s', async (_, params) => {
      const clientId = await registerAttacker();
      const res = await authorize({ client_id: clientId, redirect_uri: ATTACKER_URI, ...params });
      expect(res.status).toBe(400);
      expect(res.headers.get('Location')).toBeNull();
      expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
      expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
      const page = await res.text();
      expect(page).toContain('Start signing in again from your app.');
      expect(page).not.toContain(ATTACKER_URI);
    });
  });
});

describe('allow-list removal', () => {
  it('cuts off API access and revokes the grant', async () => {
    const session = await signInWithGitHub(1001);
    const removed = await fetchWithEnv(
      new Request(`${ORIGIN}/api/me`, {
        headers: { Authorization: `Bearer ${session.accessToken}` },
      }),
      { [ALLOW_LIST_SETTING]: 'github:3003' },
    );
    expect(removed.status).toBe(401);
    // the grant is gone: the normal env no longer accepts the tokens
    expect((await getMe(session.accessToken)).status).toBe(401);
    const res = await refresh(session.clientId, session.refreshToken);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_grant');
  });

  it('refuses a refresh and revokes the grant', async () => {
    const session = await signInWithGitHub(1001);
    const refused = await refresh(session.clientId, session.refreshToken, (req) =>
      fetchWithEnv(req, { [ALLOW_LIST_SETTING]: 'github:3003' }),
    );
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe('invalid_grant');

    const again = await refresh(session.clientId, session.refreshToken);
    expect(again.status).toBe(400);
    expect(((await again.json()) as { error: string }).error).toBe('invalid_grant');
    expect((await getMe(session.accessToken)).status).toBe(401);
  });

  it('lets an allowed identity refresh', async () => {
    const session = await signInWithGitHub(1001);
    const res = await refresh(session.clientId, session.refreshToken);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { access_token: string };
    expect(body.access_token).not.toBe(session.accessToken);
    expect((await getMe(body.access_token)).status).toBe(200);
  });
});

describe('callback failures', () => {
  it('answers 500 naming the setting when the allow-list is invalid, logging no identity', async () => {
    mockGitHub(1001);
    const { jar, state } = await atProvider('github');
    const logs = captureLogs();
    const res = await callbackWithEnv(jar, 'github', state, { [ALLOW_LIST_SETTING]: 'github:x' });
    expect(res.status).toBe(500);
    expect(await res.text()).toContain(
      "This instance's sign-in allow-list is invalid. Check CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES.",
    );
    expect(logs.text()).toBe('allow-list invalid');
  });

  it('answers 500, not an access_denied redirect, for a failure that is not an UpstreamError', async () => {
    // a response whose `ok` throws: a TypeError the GitHub client does
    // not wrap, standing in for a bug
    const broken = {
      get ok(): boolean {
        throw new TypeError('bug');
      },
    } as unknown as Response;
    mockFetch({ [GITHUB_TOKEN_ROUTE]: () => broken });
    const { jar, state } = await atProvider('github');
    const logs = captureLogs();
    const res = await callback(jar, 'github', { code: UPSTREAM_CODE.github, state });
    expect(res.status).toBe(500);
    expect(res.headers.get('Location')).toBeNull();
    expect(await res.text()).toContain('Something went wrong.');
    expect(logs.text()).toBe('web error TypeError');
  });

  it('answers 500 when D1 fails, logging only the error name', async () => {
    mockGitHub(1001);
    const { jar, state } = await atProvider('github');
    const logs = captureLogs();
    const statement = { bind: () => statement };
    const db = {
      prepare: () => statement,
      batch: () => Promise.reject(new Error('boom')),
    } as unknown as D1Database;
    const res = await callbackWithEnv(jar, 'github', state, { DB: db });
    expect(res.status).toBe(500);
    expect(await res.text()).toContain('Something went wrong.');
    expect(logs.text()).toBe('web error Error');
  });
});

// The CLI registers one loopback redirect and then listens on whatever
// port is free (RFC 8252 7.3); logout revokes its refresh token.
describe('command-line client', () => {
  it('signs in through a loopback port it did not register', async () => {
    mockGitHub(1001);
    const jar = new CookieJar();
    const registered = await registerClient('Slingshot CLI', 'http://127.0.0.1/callback');
    const client = { ...registered, redirectUri: 'http://127.0.0.1:53123/callback' };
    const pkce = await clientPkce();
    const { handle } = await startSignIn(jar, client, pkce.challenge);
    const { state } = await chooseProvider(jar, handle, 'github');
    const back = await callback(jar, 'github', { code: UPSTREAM_CODE.github, state });
    expect(back.status).toBe(302);
    const redirect = location(back);
    expect(`${redirect.origin}${redirect.pathname}`).toBe(client.redirectUri);
    expect(redirect.searchParams.get('iss')).toBe(ORIGIN);

    const session = await exchangeCode(client, clientCode(back), pkce.verifier);
    expect((await getMe(session.accessToken)).status).toBe(200);
  });

  it('ends the session when its refresh token is revoked', async () => {
    const session = await signInWithGitHub(1001);
    const revoked = await exports.default.fetch(`${ORIGIN}/oauth/token`, {
      method: 'POST',
      body: new URLSearchParams({
        token: session.refreshToken,
        token_type_hint: 'refresh_token',
        client_id: session.clientId,
      }),
    });
    expect(revoked.status).toBe(200);
    expect((await getMe(session.accessToken)).status).toBe(401);
    expect((await refresh(session.clientId, session.refreshToken)).status).toBe(400);
  });
});

describe('one provider', () => {
  const GITHUB_ONLY = { OAUTH_MICROSOFT_CLIENT_ID: '', OAUTH_MICROSOFT_CLIENT_SECRET: '' };
  const MICROSOFT_ONLY = { OAUTH_GITHUB_CLIENT_ID: '', OAUTH_GITHUB_CLIENT_SECRET: '' };

  function postConsentWithEnv(
    jar: CookieJar,
    fields: Record<string, string>,
    overrides: Partial<Env>,
  ): Promise<Response> {
    return fetchWithEnv(
      new Request(`${ORIGIN}/authorize`, {
        method: 'POST',
        headers: { Cookie: jar.header() },
        body: new URLSearchParams(fields),
      }),
      overrides,
    );
  }

  // The whole walk, every request under the same settings, up to the
  // redirect back to the client. `mock` gets the nonce sent upstream.
  async function walk(
    provider: Provider,
    overrides: Partial<Env>,
    mock: (nonce: string) => void,
  ): Promise<{ page: string; back: Response }> {
    const jar = new CookieJar();
    const client = await registerClient();
    const url = authorizeUrl(client, (await clientPkce()).challenge);
    const consent = await fetchWithEnv(new Request(url), overrides);
    jar.store(consent);
    const page = await consent.text();
    const handle = /name="handle" value="([^"]+)"/.exec(page)?.[1] ?? '';
    const chosen = await postConsentWithEnv(jar, { handle, provider }, overrides);
    jar.store(chosen);
    const upstream = location(chosen).searchParams;
    mock(upstream.get('nonce') ?? '');
    const state = upstream.get('state') ?? '';
    return { page, back: await callbackWithEnv(jar, provider, state, overrides) };
  }

  function expectClientCode(back: Response): void {
    expect(back.status).toBe(302);
    const redirect = location(back);
    expect(`${redirect.origin}${redirect.pathname}`).toBe('https://client.example/cb');
    expect(redirect.searchParams.get('code')).not.toBeNull();
  }

  it('signs in with GitHub when only GitHub is configured', async () => {
    const { page, back } = await walk('github', GITHUB_ONLY, () => {
      mockGitHub(1001);
    });
    expect(page).not.toContain('Continue with Microsoft');
    expectClientCode(back);
  });

  it('signs in with Microsoft when only Microsoft is configured', async () => {
    const keys = await microsoftKeys();
    const { page, back } = await walk('microsoft', MICROSOFT_ONLY, (nonce) => {
      mockFetch({
        [MICROSOFT_TOKEN_ROUTE]: async () =>
          Response.json({
            id_token: await keys.sign(
              msClaims(WORK_TENANT, WORK_OID, nonce, env.OAUTH_MICROSOFT_CLIENT_ID),
            ),
          }),
        [MICROSOFT_KEYS_ROUTE]: () => Response.json(keys.jwks),
      });
    });
    expect(page).not.toContain('Continue with GitHub');
    expectClientCode(back);
  });

  it.each([
    ['refuses to start the provider that is not configured', GITHUB_ONLY],
    ['ignores a secret left over from a provider that was turned off', { OAUTH_MICROSOFT_CLIENT_ID: '' }],
  ])('%s', async (_label, overrides) => {
    const jar = new CookieJar();
    const client = await registerClient();
    const { handle } = await startSignIn(jar, client, (await clientPkce()).challenge);
    const res = await postConsentWithEnv(jar, { handle, provider: 'microsoft' }, overrides);
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
    expect(await res.text()).toContain('Choose GitHub.');
  });

  it('answers 404 at the callback of a provider that is not configured', async () => {
    const { jar, state } = await atProvider('microsoft');
    const res = await callbackWithEnv(jar, 'microsoft', state, GITHUB_ONLY);
    expect(res.status).toBe(404);
  });

  it('answers 500 and stores nothing when no provider is configured', async () => {
    const client = await registerClient();
    const url = authorizeUrl(client, (await clientPkce()).challenge);
    const keyNames = async (): Promise<string[]> =>
      (await env.OAUTH_KV.list()).keys.map((key) => key.name);
    const before = await keyNames();
    const logs = captureLogs();
    const res = await fetchWithEnv(new Request(url), {
      OAUTH_GITHUB_CLIENT_ID: '',
      OAUTH_MICROSOFT_CLIENT_ID: '',
    });
    expect(res.status).toBe(500);
    expect(await res.text()).toContain('No sign-in provider is configured.');
    expect(await keyNames()).toEqual(before);
    expect(logs.text()).toBe('no sign-in provider configured');
  });

  it('keeps a session whose provider was turned off', async () => {
    const session = await signInWithGitHub(1001);
    const me = await fetchWithEnv(
      new Request(`${ORIGIN}/api/me`, {
        headers: { Authorization: `Bearer ${session.accessToken}` },
      }),
      MICROSOFT_ONLY,
    );
    expect(me.status).toBe(200);
    const res = await refresh(session.clientId, session.refreshToken, (req) =>
      fetchWithEnv(req, MICROSOFT_ONLY),
    );
    expect(res.status).toBe(200);
  });
});
