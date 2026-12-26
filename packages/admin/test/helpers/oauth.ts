import { env, exports } from 'cloudflare:workers';
import { pkcePair } from '../../src/upstream/pkce';
import { mockFetch } from './fetch-mock';
import { microsoftKeys, msClaims } from './microsoft';

// Full sign-in walks through the Worker, for this issue's tests and the
// API tests of later issues. Every outbound request is mocked.
export const ORIGIN = 'https://example.test';
export const CLIENT_REDIRECT_URI = 'https://client.example/cb';

export const GITHUB_TOKEN_ROUTE = 'POST https://github.com/login/oauth/access_token';
export const GITHUB_USER_ROUTE = 'GET https://api.github.com/user';
export const MICROSOFT_TOKEN_ROUTE =
  'POST https://login.microsoftonline.com/common/oauth2/v2.0/token';
export const MICROSOFT_KEYS_ROUTE =
  'GET https://login.microsoftonline.com/common/discovery/v2.0/keys';

// The code each mocked provider hands back at the callback.
export const UPSTREAM_CODE = { github: 'gh-code-1', microsoft: 'ms-code-1' } as const;

export type Provider = 'github' | 'microsoft';

export interface Client {
  clientId: string;
  redirectUri: string;
}

export interface SignedIn {
  accessToken: string;
  refreshToken: string;
  clientId: string;
}

// A browser's cookies: keeps what responses set, drops what they clear.
export class CookieJar {
  #cookies = new Map<string, string>();

  store(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      const [pair = '', ...attributes] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const cleared = attributes.some((a) => a.trim().toLowerCase() === 'max-age=0');
      if (cleared) {
        this.#cookies.delete(name);
      } else {
        this.#cookies.set(name, pair.slice(eq + 1).trim());
      }
    }
  }

  header(): string {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }
}

function send(jar: CookieJar, url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const cookie = jar.header();
  if (cookie !== '') {
    headers.set('Cookie', cookie);
  }
  return exports.default.fetch(new Request(url, { ...init, headers, redirect: 'manual' }));
}

export async function registerClient(
  name = 'Test App',
  redirectUri = CLIENT_REDIRECT_URI,
): Promise<Client> {
  const res = await exports.default.fetch(`${ORIGIN}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uris: [redirectUri],
      client_name: name,
      token_endpoint_auth_method: 'none',
    }),
  });
  if (res.status !== 201) {
    throw new Error(`register: status ${res.status}`);
  }
  const body = (await res.json()) as { client_id: string };
  return { clientId: body.client_id, redirectUri };
}

export function clientPkce(): Promise<{ verifier: string; challenge: string }> {
  return pkcePair();
}

export function authorizeUrl(client: Client, challenge: string): string {
  const url = new URL(`${ORIGIN}/authorize`);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    state: 'client-state',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'admin',
    resource: ORIGIN,
  }).toString();
  return url.href;
}

// GET /authorize: the consent page and the handle its form posts.
export async function startSignIn(
  jar: CookieJar,
  client: Client,
  challenge: string,
): Promise<{ page: string; handle: string; res: Response }> {
  const res = await send(jar, authorizeUrl(client, challenge));
  jar.store(res);
  const page = await res.text();
  const handle = /name="handle" value="([^"]+)"/.exec(page)?.[1];
  if (handle === undefined) {
    throw new Error(`authorize: status ${res.status}, no handle`);
  }
  return { page, handle, res };
}

// POST /authorize with a consent form.
export async function postConsent(
  jar: CookieJar,
  fields: Record<string, string>,
): Promise<Response> {
  const res = await send(jar, `${ORIGIN}/authorize`, {
    method: 'POST',
    body: new URLSearchParams(fields),
  });
  jar.store(res);
  return res;
}

// Approves consent with a provider; `state` is what the provider would
// get.
export async function chooseProvider(
  jar: CookieJar,
  handle: string,
  provider: Provider,
): Promise<{ res: Response; state: string }> {
  const res = await postConsent(jar, { handle, provider });
  const location = res.headers.get('Location');
  const state = location === null ? '' : (new URL(location).searchParams.get('state') ?? '');
  return { res, state };
}

// The provider redirecting the browser back to the Worker.
export async function callback(
  jar: CookieJar,
  provider: Provider,
  query: Record<string, string>,
): Promise<Response> {
  const url = `${ORIGIN}/oauth/callback/${provider}?${new URLSearchParams(query).toString()}`;
  const res = await send(jar, url);
  jar.store(res);
  return res;
}

// The client redeeming its code at the token endpoint.
export async function exchangeCode(
  client: Client,
  code: string,
  verifier: string,
): Promise<SignedIn> {
  const res = await exports.default.fetch(`${ORIGIN}/oauth/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: client.clientId,
      redirect_uri: client.redirectUri,
      code_verifier: verifier,
    }),
  });
  if (res.status !== 200) {
    throw new Error(`token: status ${res.status}`);
  }
  const body = (await res.json()) as { access_token: string; refresh_token: string };
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    clientId: client.clientId,
  };
}

// The code in the client redirect after a successful callback.
export function clientCode(res: Response): string {
  const location = res.headers.get('Location');
  const code = location === null ? null : new URL(location).searchParams.get('code');
  if (res.status !== 302 || code === null) {
    throw new Error(`callback: status ${res.status}, no code`);
  }
  return code;
}

// Register, consent, provider, callback and token, for one provider
// whose outbound requests are already mocked.
async function signIn(
  provider: Provider,
  onProviderRedirect: (location: URL) => void = () => {},
): Promise<SignedIn> {
  const jar = new CookieJar();
  const client = await registerClient();
  const pkce = await clientPkce();
  const { handle } = await startSignIn(jar, client, pkce.challenge);
  const { res, state } = await chooseProvider(jar, handle, provider);
  onProviderRedirect(new URL(res.headers.get('Location') ?? ''));
  const back = await callback(jar, provider, { code: UPSTREAM_CODE[provider], state });
  return exchangeCode(client, clientCode(back), pkce.verifier);
}

export function mockGitHub(githubId: number): ReturnType<typeof mockFetch> {
  return mockFetch({
    [GITHUB_TOKEN_ROUTE]: () => Response.json({ access_token: 'gho_x', token_type: 'bearer' }),
    [GITHUB_USER_ROUTE]: () => Response.json({ id: githubId, login: 'octocat' }),
  });
}

export function signInWithGitHub(githubId: number): Promise<SignedIn> {
  mockGitHub(githubId);
  return signIn('github');
}

export async function signInWithMicrosoft(tid: string, oid: string): Promise<SignedIn> {
  const keys = await microsoftKeys();
  let nonce = '';
  mockFetch({
    [MICROSOFT_TOKEN_ROUTE]: async () =>
      Response.json({
        id_token: await keys.sign(msClaims(tid, oid, nonce, env.OAUTH_MICROSOFT_CLIENT_ID)),
      }),
    [MICROSOFT_KEYS_ROUTE]: () => Response.json(keys.jwks),
  });
  return signIn('microsoft', (location) => {
    nonce = location.searchParams.get('nonce') ?? '';
  });
}

export function refresh(
  clientId: string,
  refreshToken: string,
  fetcher: (req: Request) => Promise<Response> = (req) => exports.default.fetch(req),
): Promise<Response> {
  return fetcher(
    new Request(`${ORIGIN}/oauth/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
      }),
    }),
  );
}

export function getMe(accessToken: string): Promise<Response> {
  return exports.default.fetch(`${ORIGIN}/api/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}
