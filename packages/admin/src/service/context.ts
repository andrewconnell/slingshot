import type { AuthProps } from '../auth/props';

// Who made a change, as change_log records it.
export type Actor = { kind: 'identity' | 'api_token'; id: string };

export function actorOf(auth: AuthProps): Actor {
  return auth.via === 'oauth'
    ? { kind: 'identity', id: auth.identityId }
    : { kind: 'api_token', id: auth.tokenId };
}

// Everything a service needs from its caller (the REST API, MCP tools
// or the CSV apply), with no Hono types. waitUntil keeps background
// work, such as the delayed KV reconcile, alive after the response.
export interface ServiceContext {
  env: Env;
  accountId: string;
  actor: Actor;
  now: Date;
  waitUntil(p: Promise<unknown>): void;
}

// The service context of one authenticated request, for any caller
// that holds the auth props and its runtime's waitUntil.
export function serviceContextOf(
  env: Env,
  auth: AuthProps,
  waitUntil: (p: Promise<unknown>) => void,
): ServiceContext {
  return {
    env,
    accountId: auth.accountId,
    actor: actorOf(auth),
    now: new Date(),
    waitUntil,
  };
}
