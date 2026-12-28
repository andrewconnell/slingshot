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
import { openApiDocument, PRODUCT_VERSION, serverCard } from '../discovery';
import { apiError } from '../http';
import { homeHtml, homeLinks, homeMarkdown, llmsTxt, prefersMarkdown, robotsTxt, sitemapXml } from './home';
import { authorizeErrorResponse, htmlPage, PAGE_HEADERS } from './html';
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

// The front door for agents and scanners that start at `/`: a page in
// HTML or Markdown, llms.txt, robots.txt and sitemap.xml. Nothing per person, so
// cacheable; the page keeps the strict page headers.
function registerHomeRoutes(app: Hono<WebEnv>): void {
  app.get('/', (c) => {
    const origin = adminOrigin(c.env);
    const markdown = prefersMarkdown(c.req.header('Accept'));
    const headers: Record<string, string> = {
      ...PAGE_HEADERS,
      'Cache-Control': PUBLIC_CACHE,
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Accept',
      Link: homeLinks(origin),
    };
    if (markdown) {
      headers['Content-Type'] = 'text/markdown; charset=utf-8';
      return c.body(homeMarkdown(origin, PRODUCT_VERSION), 200, headers);
    }
    return c.body(homeHtml(origin, PRODUCT_VERSION), 200, headers);
  });
  app.get('/llms.txt', (c) =>
    c.body(llmsTxt(adminOrigin(c.env), PRODUCT_VERSION), 200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': PUBLIC_CACHE,
    }),
  );
  app.get('/robots.txt', (c) =>
    c.body(robotsTxt(adminOrigin(c.env)), 200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': PUBLIC_CACHE,
    }),
  );
  app.get('/sitemap.xml', (c) =>
    c.body(sitemapXml(adminOrigin(c.env)), 200, {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': PUBLIC_CACHE,
    }),
  );
}

// The provider's defaultHandler: every path OAuthProvider does not own
// and that needs no token. The consent page, the upstream callbacks and
// the discovery documents go here.
export function createWebApp(): Hono<WebEnv> {
  const app = new Hono<WebEnv>();
  registerSignInRoutes(app);
  registerDiscoveryRoutes(app);
  registerHomeRoutes(app);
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
