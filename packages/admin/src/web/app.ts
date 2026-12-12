import { Hono } from 'hono';
import { apiError } from '../http';
import { authorizeErrorResponse, htmlPage } from './html';
import { registerSignInRoutes, type WebEnv } from './sign-in';

// The provider's defaultHandler: every path OAuthProvider does not own
// and that needs no token. The consent page, the upstream callbacks and
// the discovery documents go here.
export function createWebApp(): Hono<WebEnv> {
  const app = new Hono<WebEnv>();
  registerSignInRoutes(app);
  app.notFound(() => apiError('not_found', 'Not found.', 404));
  // Hono passes only Error instances here. The library's authorization
  // errors become a redirect or a 400 page; anything else is a 500 that
  // logs only the error's name.
  app.onError((err) => {
    const handled = authorizeErrorResponse(err);
    if (handled !== null) {
      return handled;
    }
    console.error('web error', err.name);
    return htmlPage('Something went wrong', '<p>Something went wrong.</p>', 500);
  });
  return app;
}
