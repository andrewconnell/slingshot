import {
  GrantType,
  OAuthError,
  OAuthProvider,
  type TokenExchangeCallbackOptions,
} from '@cloudflare/workers-oauth-provider';
import { createApiApp } from './api/app';
import { guardApi } from './auth/guard';
import { parseAuthProps, type AuthProps } from './auth/props';
import { GRANTED_SCOPES } from './auth/scopes';
import { isAllowed } from './config';
import { mcpPlaceholder } from './mcp';
import { resolveApiToken } from './tokens/store';
import { createWebApp } from './web/app';

// Runs on every token-endpoint grant. A refresh re-checks the
// allow-list; invalid_grant makes the library revoke the grant and its
// tokens.
export function onTokenExchange(options: TokenExchangeCallbackOptions<Env>): void {
  if (options.grantType !== GrantType.REFRESH_TOKEN) {
    return;
  }
  const props = parseAuthProps(options.props);
  if (props === null || props.via !== 'oauth') {
    throw new OAuthError('invalid_grant', { description: 'Sign in again.' });
  }
  const verdict = isAllowed(options.env, props.identityKey);
  if (verdict === 'denied') {
    throw new OAuthError('invalid_grant', {
      description: 'This identity is no longer allowed to sign in.',
    });
  }
  if (verdict === 'misconfigured') {
    throw new OAuthError('server_error', {
      description: 'The sign-in allow-list is invalid.',
      statusCode: 500,
    });
  }
}

// The Worker's OAuth authorization server and protected resource for
// one origin. Default TTLs: access 1 h, refresh 30 days, DCR clients
// 90 days.
export function buildProvider(origin: string): OAuthProvider<Env> {
  const web = createWebApp();
  return new OAuthProvider<Env>({
    apiHandlers: {
      '/api': guardApi(createApiApp()),
      '/mcp': guardApi(mcpPlaceholder),
    },
    defaultHandler: { fetch: (req, env, ctx) => web.fetch(req, env, ctx) },
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    scopesSupported: [...GRANTED_SCOPES],
    requiredScopes: [...GRANTED_SCOPES],
    resourceMetadata: { resource: origin, resource_name: 'Slingshot admin API and MCP server' },
    clientIdMetadataDocumentEnabled: true,
    // Called for bearer tokens that are not the provider's own. A
    // revoked or unknown API token resolves to null: 401.
    resolveExternalToken: async ({ token, env }) => {
      const hit = await resolveApiToken(env.DB, token, new Date());
      if (hit === null) {
        return null;
      }
      const props: AuthProps = {
        v: 1,
        via: 'api_token',
        accountId: hit.accountId,
        tokenId: hit.tokenId,
      };
      return { props, audience: origin };
    },
    tokenExchangeCallback: onTokenExchange,
    // Fixed fields only: never the request, a token or a description.
    onError: ({ status, code, internal }) => {
      console.warn('oauth error', {
        status,
        code,
        category: internal.category,
        reason: internal.reason,
      });
    },
  });
}
