import { githubIdentityKey } from '../config';
import { fetchJson, isRecord, UpstreamError } from './errors';
import type { UpstreamIdentity } from './errors';

export function githubAuthorizeUrl(o: {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
}): string {
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', o.clientId);
  url.searchParams.set('redirect_uri', o.redirectUri);
  url.searchParams.set('state', o.state);
  url.searchParams.set('code_challenge', o.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('allow_signup', 'false');
  return url.href;
}

// Exchanges the code and reads the numeric account id. The GitHub
// token is used once and dropped.
export async function githubIdentity(o: {
  code: string;
  verifier: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
}): Promise<UpstreamIdentity> {
  const token = await fetchJson(
    'github token',
    'https://github.com/login/oauth/access_token',
    {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new URLSearchParams({
        client_id: o.clientId,
        client_secret: o.clientSecret,
        code: o.code,
        redirect_uri: o.redirectUri,
        code_verifier: o.verifier,
      }),
    },
  );
  // GitHub answers 200 with { error } for a bad code
  if (!isRecord(token) || typeof token.access_token !== 'string') {
    throw new UpstreamError('github token: no access token');
  }
  const user = await fetchJson('github user', 'https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${token.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'slingshot-admin',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (
    !isRecord(user) ||
    typeof user.id !== 'number' ||
    !Number.isSafeInteger(user.id) ||
    user.id <= 0
  ) {
    throw new UpstreamError('github user: invalid id');
  }
  return {
    provider: 'github',
    subject: String(user.id),
    key: githubIdentityKey(user.id),
  };
}
