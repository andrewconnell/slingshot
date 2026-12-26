import { authorizationErrorRedirect } from '@cloudflare/workers-oauth-provider';
import type { Context, Hono } from 'hono';
import type { AuthProps } from '../auth/props';
import { ensureIdentity } from '../auth/identity';
import { oauthApi } from '../auth/oauth-api';
import { GRANTED_SCOPES } from '../auth/scopes';
import { adminOrigin, isAllowed } from '../config';
import { apiError } from '../http';
import { UpstreamError, type UpstreamIdentity } from '../upstream/errors';
import { githubAuthorizeUrl, githubIdentity } from '../upstream/github';
import { microsoftAuthorizeUrl, microsoftIdentity } from '../upstream/microsoft';
import { pkcePair, randomToken } from '../upstream/pkce';
import { consentPage } from './consent';
import { escapeHtml, htmlPage } from './html';
import {
  configuredProviders,
  isProvider,
  PROVIDER_NAME,
  providerCredentials,
  PROVIDERS,
  type Provider,
  type ProviderCredentials,
} from './providers';

export type WebEnv = { Bindings: Env };

// What beginUpstream() stores with the state and finishUpstream()
// returns at the callback. Never sent to the provider.
export type UpstreamData = { provider: Provider; verifier: string; nonce: string };

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

// The stored data, or null when it is not what POST /authorize saved.
function parseUpstreamData(x: unknown): UpstreamData | null {
  if (typeof x !== 'object' || x === null) {
    return null;
  }
  const { provider, verifier, nonce } = x as Record<string, unknown>;
  return isProvider(provider) && nonEmpty(verifier) && nonEmpty(nonce)
    ? { provider, verifier, nonce }
    : null;
}

function callbackUri(env: Env, provider: Provider): string {
  return `${adminOrigin(env)}/oauth/callback/${provider}`;
}

function redirect(location: string, headers: Headers): Response {
  headers.set('Location', location);
  return new Response(null, { status: 302, headers });
}

function restartPage(message: string, headers: Headers): Response {
  return htmlPage(
    'Sign-in failed',
    `<p>${escapeHtml(message)} Start signing in again from your app.</p>`,
    400,
    headers,
  );
}

// GET /authorize: validate the client's request and show consent.
async function showConsent(c: Context<WebEnv>): Promise<Response> {
  const providers = configuredProviders(c.env);
  if (providers.length === 0) {
    console.error('no sign-in provider configured');
    return htmlPage(
      'Sign-in unavailable',
      '<p>No sign-in provider is configured. Set the client id and client secret of GitHub or Microsoft, and deploy again.</p>',
      500,
    );
  }
  const api = oauthApi(c.env);
  const authRequest = await api.parseAuthRequest(c.req.raw);
  // before beginConsent: a failed client lookup leaves nothing in KV
  const description = await api.describeConsent(authRequest);
  const consent = await api.beginConsent(authRequest);
  return htmlPage(
    'Sign in to Slingshot',
    consentPage(description, consent.handle, providers),
    200,
    consent.headers,
  );
}

// POST /authorize: deny, or approve and send the browser to the chosen
// provider. The library refuses a handle without its binding cookie.
async function answerConsent(c: Context<WebEnv>): Promise<Response> {
  const form = await c.req.parseBody();
  const field = (name: string): string => {
    const value = form[name];
    return typeof value === 'string' ? value : '';
  };
  const handle = field('handle');
  const api = oauthApi(c.env);
  if (field('decision') === 'deny') {
    const denied = await api.denyConsent(c.req.raw, handle);
    return redirect(denied.redirectTo, denied.headers);
  }
  const provider = field('provider');
  const credentials = isProvider(provider) ? providerCredentials(c.env, provider) : null;
  if (!isProvider(provider) || credentials === null) {
    const names = configuredProviders(c.env)
      .map((configured) => PROVIDER_NAME[configured])
      .join(' or ');
    return htmlPage('Sign-in failed', `<p>Choose ${names}.</p>`, 400);
  }
  const approved = await api.approveConsent(c.req.raw, handle, { scope: [...GRANTED_SCOPES] });
  const { verifier, challenge } = await pkcePair();
  const nonce = randomToken();
  const data: UpstreamData = { provider, verifier, nonce };
  const { state, headers } = await api.beginUpstream(approved.request, {
    data,
    headers: approved.headers,
  });
  const redirectUri = callbackUri(c.env, provider);
  const { clientId } = credentials;
  const location =
    provider === 'github'
      ? githubAuthorizeUrl({ clientId, redirectUri, state, challenge })
      : microsoftAuthorizeUrl({ clientId, redirectUri, state, challenge, nonce });
  return redirect(location, headers);
}

function upstreamIdentity(
  env: Env,
  data: UpstreamData,
  credentials: ProviderCredentials,
  code: string,
): Promise<UpstreamIdentity> {
  const redirectUri = callbackUri(env, data.provider);
  return data.provider === 'github'
    ? githubIdentity({
        code,
        verifier: data.verifier,
        redirectUri,
        ...credentials,
      })
    : microsoftIdentity({
        code,
        verifier: data.verifier,
        nonce: data.nonce,
        redirectUri,
        ...credentials,
      });
}

// GET /oauth/callback/<provider>: the provider sends the browser back.
// The state works once, only in the browser that started it, and only
// at the callback of the provider it was created for. A provider that
// is not configured has no callback.
async function finishSignIn(c: Context<WebEnv>, provider: Provider): Promise<Response> {
  const credentials = providerCredentials(c.env, provider);
  if (credentials === null) {
    return apiError('not_found', 'Not found.', 404);
  }
  const api = oauthApi(c.env);
  const { request: original, data: stored, headers } = await api.finishUpstream(c.req.raw);
  const data = parseUpstreamData(stored);
  if (data === null) {
    return restartPage('This sign-in could not be completed.', headers);
  }
  if (data.provider !== provider) {
    return restartPage('This sign-in does not match the provider that answered.', headers);
  }
  const query = new URL(c.req.url).searchParams;
  if (query.get('error') !== null) {
    return redirect(
      authorizationErrorRedirect(
        original,
        'access_denied',
        'Sign-in was cancelled or failed at the provider.',
      ),
      headers,
    );
  }
  const code = query.get('code');
  if (code === null || code === '') {
    return restartPage('The provider did not return a sign-in code.', headers);
  }

  let identity: UpstreamIdentity;
  try {
    identity = await upstreamIdentity(c.env, data, credentials, code);
  } catch (error) {
    if (!(error instanceof UpstreamError)) {
      throw error;
    }
    // UpstreamError messages are fixed text: never a code or token
    console.warn('upstream sign-in failed', error.message);
    return redirect(
      authorizationErrorRedirect(
        original,
        'access_denied',
        `Sign-in with ${PROVIDER_NAME[provider]} failed.`,
      ),
      headers,
    );
  }

  const verdict = isAllowed(c.env, identity.key);
  if (verdict === 'misconfigured') {
    // isAllowed logged the fixed line; the identity is not logged
    return htmlPage(
      'Sign-in unavailable',
      "<p>This instance's sign-in allow-list is invalid. Check CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES.</p>",
      500,
      headers,
    );
  }
  if (verdict === 'denied') {
    // shows people only their own key, so an operator can allow it
    return htmlPage(
      'Sign-in refused',
      `<p>This account is not allowed to sign in.</p>
<p>Its identity: <code>${escapeHtml(identity.key)}</code></p>
<p>To allow it, add this value to CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES and redeploy.</p>`,
      403,
      headers,
    );
  }

  const { identityId, accountId } = await ensureIdentity(
    c.env.DB,
    identity.provider,
    identity.subject,
    new Date(),
  );
  const props: AuthProps = { v: 1, via: 'oauth', accountId, identityId, identityKey: identity.key };
  // userId is the identity id: guardApi revokes grants listed by it
  const { redirectTo } = await api.completeAuthorization({
    request: original,
    userId: identityId,
    metadata: {},
    scope: [...GRANTED_SCOPES],
    props,
  });
  return redirect(redirectTo, headers);
}

export function registerSignInRoutes(app: Hono<WebEnv>): void {
  app.get('/authorize', showConsent);
  app.post('/authorize', answerConsent);
  for (const provider of PROVIDERS) {
    app.get(`/oauth/callback/${provider}`, (c) => finishSignIn(c, provider));
  }
}
