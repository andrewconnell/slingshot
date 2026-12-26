import { createHash, randomBytes } from 'node:crypto';
import type { Deps } from '../deps.ts';
import {
  HttpError,
  UNEXPECTED_ANSWER,
  fetchJson,
  sendWithRetry,
  type RetryPolicy,
} from '../http.ts';
import { isObj } from '../json.ts';
import type { Session } from './credentials.ts';

/**
 * The loopback redirect the CLI registers. The Worker lets the port
 * differ at sign-in, so one registration serves every listener.
 */
export const REGISTERED_REDIRECT = 'http://127.0.0.1/callback';

const RETRY: RetryPolicy = { maxAttempts: 3, retryOn403: false };
// One attempt and no wait. An authorization code must not be sent
// twice: a second use revokes its grant.
export const ONCE: RetryPolicy = { maxAttempts: 1, retryOn403: false };

// The only codes repeated to the user. The answer is the server's text
// and can echo what was sent, a token included.
const ERROR_CODES = new Set([
  'access_denied',
  'invalid_client',
  'invalid_client_metadata',
  'invalid_grant',
  'invalid_redirect_uri',
  'invalid_request',
  'invalid_scope',
  'invalid_target',
  'server_error',
  'temporarily_unavailable',
  'unauthorized_client',
  'unsupported_grant_type',
  'unsupported_token_type',
]);

/** A refusal from an OAuth endpoint, known by its error code alone. */
export class OAuthRequestError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(`The sign-in request was refused: ${code} (${status}).`);
  }
}

function refusal(status: number, body: unknown): OAuthRequestError {
  const error = isObj(body) ? body.error : undefined;
  const code =
    typeof error === 'string' && ERROR_CODES.has(error)
      ? error
      : 'unknown_error';
  return new OAuthRequestError(code, status);
}

/**
 * An HttpError without its cause and body, which can hold what the
 * request sent and would show when the error is printed.
 */
function withoutDetail(error: unknown): unknown {
  return error instanceof HttpError
    ? new HttpError(error.status, error.message)
    : error;
}

/** A POST that never follows a redirect to another host. */
function post(contentType: string, body: string): RequestInit {
  return {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': contentType, accept: 'application/json' },
    body,
  };
}

function form(fields: Record<string, string>): RequestInit {
  return post(
    'application/x-www-form-urlencoded',
    new URLSearchParams(fields).toString(),
  );
}

async function answer(
  deps: Deps,
  url: string,
  init: RequestInit,
  policy: RetryPolicy,
): Promise<unknown> {
  let out: { res: Response; body: unknown };
  try {
    out = await fetchJson(deps, url, init, policy);
  } catch (error) {
    throw withoutDetail(error);
  }
  if (!out.res.ok) throw refusal(out.res.status, out.body);
  return out.body;
}

export async function registerClient(
  deps: Deps,
  origin: string,
): Promise<string> {
  const body = await answer(
    deps,
    `${origin}/oauth/register`,
    post(
      'application/json',
      JSON.stringify({
        client_name: 'Slingshot CLI',
        redirect_uris: [REGISTERED_REDIRECT],
        token_endpoint_auth_method: 'none',
      }),
    ),
    RETRY,
  );
  if (!isObj(body) || typeof body.client_id !== 'string') {
    throw new Error(UNEXPECTED_ANSWER);
  }
  return body.client_id;
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function authorizeUrl(
  origin: string,
  p: {
    clientId: string;
    redirectUri: string;
    state: string;
    challenge: string;
  },
): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
    scope: 'admin',
    resource: origin,
  });
  return `${origin}/authorize?${query.toString()}`;
}

async function tokenRequest(
  deps: Deps,
  origin: string,
  clientId: string,
  fields: Record<string, string>,
  policy: RetryPolicy,
): Promise<Session> {
  const body = await answer(
    deps,
    `${origin}/oauth/token`,
    form({ ...fields, client_id: clientId }),
    policy,
  );
  if (
    !isObj(body) ||
    typeof body.access_token !== 'string' ||
    typeof body.refresh_token !== 'string' ||
    typeof body.expires_in !== 'number'
  ) {
    throw new Error(UNEXPECTED_ANSWER);
  }
  const expires = new Date(deps.now().getTime() + body.expires_in * 1000);
  if (Number.isNaN(expires.getTime())) throw new Error(UNEXPECTED_ANSWER);
  return {
    clientId,
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: expires.toISOString(),
  };
}

export function exchangeCode(
  deps: Deps,
  origin: string,
  p: {
    clientId: string;
    redirectUri: string;
    code: string;
    verifier: string;
  },
): Promise<Session> {
  return tokenRequest(
    deps,
    origin,
    p.clientId,
    {
      grant_type: 'authorization_code',
      code: p.code,
      redirect_uri: p.redirectUri,
      code_verifier: p.verifier,
    },
    ONCE,
  );
}

/**
 * Safe to retry: the Worker accepts the previous refresh token until
 * the new one is used.
 */
export function refreshSession(
  deps: Deps,
  origin: string,
  session: Session,
): Promise<Session> {
  return tokenRequest(
    deps,
    origin,
    session.clientId,
    { grant_type: 'refresh_token', refresh_token: session.refreshToken },
    RETRY,
  );
}

export async function revokeSession(
  deps: Deps,
  origin: string,
  session: Session,
  policy: RetryPolicy = RETRY,
): Promise<void> {
  let res: Response;
  try {
    // not fetchJson: a revocation answers with an empty body
    res = await sendWithRetry(
      deps,
      `${origin}/oauth/token`,
      form({
        token: session.refreshToken,
        token_type_hint: 'refresh_token',
        client_id: session.clientId,
      }),
      policy,
    );
  } catch (error) {
    throw withoutDetail(error);
  }
  if (!res.ok) {
    throw refusal(res.status, await res.json().catch(() => undefined));
  }
}
