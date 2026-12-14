import { OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { parseAuthProps, type AuthProps } from '../auth/props';
import { adminOrigin } from '../config';
import { apiError, unauthorized } from '../http';
import { ApiFailure } from '../service/errors';
import { registerBulkRoutes } from './bulk';
import { registerDomainRoutes } from './domains';
import { registerHistoryRoutes } from './history';
import { registerLinkRoutes } from './links';
import { registerMeRoutes } from './me';
import { registerOgRoutes } from './og';
import { registerReportRoutes } from './reports';
import { registerStatsRoutes } from './stats';
import { registerTagRoutes } from './tags';
import { registerTemplateRoutes } from './templates';
import { registerTokenRoutes } from './tokens';

export type ApiEnv = { Bindings: Env; Variables: { auth: AuthProps } };

// Exposes the caller to routes as c.var.auth. guardApi() has already
// checked the props; this keeps a route from running without them.
export const requireAuth: MiddlewareHandler<ApiEnv> = async (c, next) => {
  const props = parseAuthProps(c.executionCtx.props);
  if (props === null) {
    return unauthorized(adminOrigin(c.env));
  }
  c.set('auth', props);
  await next();
};

// The REST API under /api. Each resource module exports
// register<Resource>Routes(app), defines its routes with createRoute
// (paths relative to /api), reads c.var.auth.accountId, and is called
// here.
export function createApiApp(): OpenAPIHono<ApiEnv> {
  const app = new OpenAPIHono<ApiEnv>({
    defaultHook: (result) => {
      if (!result.success) {
        // a failed parse always has at least one issue
        return apiError('invalid_request', result.error.issues[0]!.message, 400);
      }
    },
  }).basePath('/api');
  app.use('*', requireAuth);
  app.notFound(() => apiError('not_found', 'No such API route.', 404));
  // Hono passes only Error instances here. A service refuses a request
  // by throwing an ApiFailure, answered as is and not logged. Hono's
  // JSON validator throws a 400 for an unparsable body; zod-openapi's
  // media-type gate throws a 415 for a body that is not JSON.
  app.onError((err) => {
    if (err instanceof ApiFailure) {
      return apiError(err.code, err.message, err.status);
    }
    if (err instanceof HTTPException && err.status === 400) {
      return apiError('invalid_request', 'The request body could not be parsed.', 400);
    }
    if (err instanceof HTTPException && err.status === 415) {
      return apiError('invalid_request', 'The request body must be JSON.', 400);
    }
    console.error('api error', err.name);
    return apiError('internal_error', 'Something went wrong.', 500);
  });
  registerMeRoutes(app);
  registerTokenRoutes(app);
  registerDomainRoutes(app);
  registerTemplateRoutes(app);
  registerLinkRoutes(app);
  registerHistoryRoutes(app);
  registerTagRoutes(app);
  registerStatsRoutes(app);
  registerReportRoutes(app);
  registerBulkRoutes(app);
  registerOgRoutes(app);
  return app;
}
