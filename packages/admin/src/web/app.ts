import { Hono } from 'hono';
import { apiError } from '../http';

// The provider's defaultHandler: every path OAuthProvider does not own
// and that needs no token. The consent page, the upstream callbacks and
// the discovery documents go here.
export function createWebApp(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  app.notFound(() => apiError('not_found', 'Not found.', 404));
  return app;
}
