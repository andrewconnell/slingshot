import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import { StatsQuery, StatsSchema, TopLinksQuery, TopLinksSchema } from '../stats/schemas';
import { getStats, getTopLinks } from '../stats/service';
import type { ApiEnv } from './app';
import { serviceContext } from './context';
import { errorResponse } from './errors';

const tags = ['stats'];

const getStatsRoute = createRoute({
  method: 'get',
  path: '/stats',
  operationId: 'getStats',
  tags,
  request: { query: StatsQuery },
  responses: {
    200: {
      description:
        'Clicks of one link, tag or domain over an inclusive UTC day range (default: the last 30 days).',
      content: { 'application/json': { schema: StatsSchema } },
    },
    400: errorResponse(
      'The request is not valid: no subject or more than one, or a range that is reversed or longer than 3660 days (`invalid_range`).',
    ),
    401: errorResponse('No valid token.'),
    404: errorResponse('No such link, tag or domain in this account.'),
  },
});

const getTopLinksRoute = createRoute({
  method: 'get',
  path: '/stats/top-links',
  operationId: 'getTopLinks',
  tags,
  request: { query: TopLinksQuery },
  responses: {
    200: {
      description: 'The links with the most clicks in the range, most first.',
      content: { 'application/json': { schema: TopLinksSchema } },
    },
    400: errorResponse('The request is not valid, or the range is not (`invalid_range`).'),
    401: errorResponse('No valid token.'),
    404: errorResponse('No such tag or domain in this account.'),
  },
});

// GET /api/stats and GET /api/stats/top-links.
export function registerStatsRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(getStatsRoute, async (c) => {
    const stats = await getStats(serviceContext(c), c.req.valid('query'));
    c.header('Cache-Control', 'no-store');
    return c.json(stats, 200);
  });
  app.openapi(getTopLinksRoute, async (c) => {
    const top = await getTopLinks(serviceContext(c), c.req.valid('query'));
    c.header('Cache-Control', 'no-store');
    return c.json(top, 200);
  });
}
