import type { Context } from 'hono';
import { serviceContextOf, type ServiceContext } from '../service/context';
import type { ApiEnv } from './app';

// The service context of an API request.
export function serviceContext(c: Context<ApiEnv>): ServiceContext {
  return serviceContextOf(c.env, c.var.auth, (p) => c.executionCtx.waitUntil(p));
}
