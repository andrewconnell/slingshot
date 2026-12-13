import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import { BulkDryRunBody, BulkPlanSchema } from '../bulk/schemas';
import { dryRunBulk } from '../bulk/service';
import type { ApiEnv } from './app';
import { serviceContext } from './context';
import { errorResponse } from './errors';

const tags = ['bulk'];

const bulkDryRunRoute = createRoute({
  method: 'post',
  path: '/bulk/dry-run',
  operationId: 'bulkDryRun',
  tags,
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: BulkDryRunBody } },
    },
  },
  responses: {
    200: {
      description:
        'The stored plan: every change, the unchanged count and every refused link. Nothing is written to the links; confirm the plan by its id and digest before it expires (15 minutes).',
      content: { 'application/json': { schema: BulkPlanSchema } },
    },
    400: errorResponse(
      'The request is not valid: no filter (`filter_required`), more than 100 matching links (`too_many_links`), or an unknown target domain (`unknown_domain`).',
    ),
    401: errorResponse('No valid token.'),
  },
});

// POST /api/bulk/dry-run.
export function registerBulkRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(bulkDryRunRoute, async (c) => {
    const plan = await dryRunBulk(serviceContext(c), c.req.valid('json'));
    c.header('Cache-Control', 'no-store');
    return c.json(plan, 200);
  });
}
