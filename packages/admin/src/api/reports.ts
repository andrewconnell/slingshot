import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import {
  HealthQuery,
  HealthReportSchema,
  NotFoundQuery,
  NotFoundReportSchema,
} from '../reports/schemas';
import { getHealthReport, getNotFoundReport } from '../reports/service';
import type { ApiEnv } from './app';
import { serviceContext } from './context';
import { errorResponse } from './errors';

const tags = ['reports'];

const getNotFoundReportRoute = createRoute({
  method: 'get',
  path: '/reports/not-found',
  operationId: 'getNotFoundReport',
  tags,
  request: { query: NotFoundQuery },
  responses: {
    200: {
      description:
        'The paths that answered not found over an inclusive UTC day range (default: the last 30 days), most hits first.',
      content: { 'application/json': { schema: NotFoundReportSchema } },
    },
    400: errorResponse('The request is not valid, or the range is not (`invalid_range`).'),
    401: errorResponse('No valid token.'),
    404: errorResponse('No such domain in this account.'),
  },
});

const getHealthReportRoute = createRoute({
  method: 'get',
  path: '/reports/health',
  operationId: 'getHealthReport',
  tags,
  request: { query: HealthQuery },
  responses: {
    200: {
      description:
        'Link counts by health status and schedule, and the links whose last check found a problem, newest check first.',
      content: { 'application/json': { schema: HealthReportSchema } },
    },
    400: errorResponse('The request is not valid.'),
    401: errorResponse('No valid token.'),
    404: errorResponse('No such domain or tag in this account.'),
  },
});

// GET /api/reports/not-found and GET /api/reports/health.
export function registerReportRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(getNotFoundReportRoute, async (c) => {
    const report = await getNotFoundReport(serviceContext(c), c.req.valid('query'));
    c.header('Cache-Control', 'no-store');
    return c.json(report, 200);
  });
  app.openapi(getHealthReportRoute, async (c) => {
    const report = await getHealthReport(serviceContext(c), c.req.valid('query'));
    c.header('Cache-Control', 'no-store');
    return c.json(report, 200);
  });
}
