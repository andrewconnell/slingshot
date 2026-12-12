import { adminOrigin, isAllowed } from '../config';
import { apiError, unauthorized } from '../http';
import { oauthApi } from './oauth-api';
import { parseAuthProps } from './props';

interface Handler {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response>;
}

// Revokes every grant of an identity, following the cursor.
async function revokeAllGrants(env: Env, identityId: string): Promise<void> {
  const api = oauthApi(env);
  let cursor: string | undefined;
  do {
    const page = await api.listUserGrants(identityId, { cursor });
    for (const grant of page.items) {
      await api.revokeGrant(grant.id, identityId);
    }
    cursor = page.cursor;
  } while (cursor !== undefined);
}

// Wraps the API handler: only a caller whose props parse, and whose
// identity is still on the allow-list, reaches it. A removed identity
// loses its OAuth grants; API tokens stay valid until revoked.
export function guardApi(handler: Handler): {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response>;
} {
  return {
    async fetch(request, env, ctx) {
      const props = parseAuthProps(ctx.props);
      if (props === null) {
        return unauthorized(adminOrigin(env));
      }
      if (props.via === 'oauth') {
        const verdict = isAllowed(env, props.identityKey);
        if (verdict === 'misconfigured') {
          return apiError('server_misconfigured', 'The sign-in allow-list is invalid.', 500);
        }
        if (verdict === 'denied') {
          await revokeAllGrants(env, props.identityId);
          return unauthorized(adminOrigin(env));
        }
      }
      return handler.fetch(request, env, ctx);
    },
  };
}
