import {
  ADMIN_PATHS,
  AI_CATALOG_PATHS,
  aiCatalog,
  API_CATALOG_CONTENT_TYPE,
  apiCatalog,
} from '@andrewconnell/slingshot-core';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { adminOrigin } from '../config';
import { openApiDocument, serverCard } from '../discovery';
import { apiError } from '../http';
import { authorizeErrorResponse, htmlPage } from './html';
import { registerSignInRoutes, type WebEnv } from './sign-in';

const CATALOG_PATH = '/.well-known/api-catalog';
const PUBLIC_CACHE = 'public, max-age=300';

// The public discovery documents: readable by any origin, cacheable,
// built from the configured origin.
function registerDiscoveryRoutes(app: Hono<WebEnv>): void {
  const paths = [
    ADMIN_PATHS.mcpServerCard,
    CATALOG_PATH,
    ADMIN_PATHS.openapi,
    ...AI_CATALOG_PATHS,
  ];
  for (const path of paths) {
    app.use(path, cors({ origin: '*', allowMethods: ['GET', 'HEAD', 'OPTIONS'] }));
  }
  app.get(ADMIN_PATHS.mcpServerCard, (c) =>
    c.json(serverCard(adminOrigin(c.env)), 200, { 'Cache-Control': PUBLIC_CACHE }),
  );
  app.get(ADMIN_PATHS.openapi, (c) =>
    c.json(openApiDocument(adminOrigin(c.env)), 200, { 'Cache-Control': PUBLIC_CACHE }),
  );
  for (const path of AI_CATALOG_PATHS) {
    app.get(path, (c) =>
      c.json(aiCatalog(new URL(adminOrigin(c.env)).hostname), 200, {
        'Cache-Control': PUBLIC_CACHE,
      }),
    );
  }
  app.get(CATALOG_PATH, (c) => {
    const origin = adminOrigin(c.env);
    return c.body(JSON.stringify(apiCatalog(new URL(origin).hostname)), 200, {
      'Content-Type': API_CATALOG_CONTENT_TYPE,
      'Cache-Control': PUBLIC_CACHE,
      Link: `<${origin}${CATALOG_PATH}>; rel="api-catalog"`,
    });
  });
}

// The provider's defaultHandler: every path OAuthProvider does not own
// and that needs no token. The consent page, the upstream callbacks and
// the discovery documents go here.
export function createWebApp(): Hono<WebEnv> {
  const app = new Hono<WebEnv>();
  registerSignInRoutes(app);
  registerDiscoveryRoutes(app);
  app.notFound(() => apiError('not_found', 'Not found.', 404));
  // Hono passes only Error instances here. The library's authorization
  // errors become a local 400 page, never a redirect; anything else is
  // a 500 that logs only the error's name.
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
