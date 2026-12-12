import type { Context } from 'hono';
import { actorOf, type ServiceContext } from '../service/context';
import type { ApiEnv } from './app';

// The service context of an API request.
export function serviceContext(c: Context<ApiEnv>): ServiceContext {
  return {
    env: c.env,
    accountId: c.var.auth.accountId,
    actor: actorOf(c.var.auth),
    now: new Date(),
    waitUntil: (p) => c.executionCtx.waitUntil(p),
  };
}
