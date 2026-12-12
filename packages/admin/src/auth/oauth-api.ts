import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

// OAuthProvider injects OAUTH_PROVIDER into env for the requests it
// routes; it is not a declared binding.
export function oauthApi(env: Env): OAuthHelpers {
  const helpers = (env as Env & { OAUTH_PROVIDER?: OAuthHelpers }).OAUTH_PROVIDER;
  if (helpers === undefined) {
    throw new Error('OAUTH_PROVIDER is missing: the request did not come through OAuthProvider');
  }
  return helpers;
}
