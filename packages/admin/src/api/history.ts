import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { HistoryBody, HistoryResultSchema, importLinkHistory } from '../history/service';
import type { ApiEnv } from './app';
import { serviceContext } from './context';
import { errorResponse } from './errors';

const IdParams = z.object({ id: z.uuid() });

const importLinkHistoryRoute = createRoute({
  method: 'put',
  path: '/links/{id}/history',
  operationId: 'importLinkHistory',
  tags: ['links'],
  request: {
    params: IdParams,
    body: {
      required: true,
      content: { 'application/json': { schema: HistoryBody } },
    },
  },
  responses: {
    200: {
      description: "The imported history replaced the link's earlier short.io history.",
      content: { 'application/json': { schema: HistoryResultSchema } },
    },
    400: errorResponse('The request is not valid.'),
    401: errorResponse('No valid token.'),
    404: errorResponse('No such link in this account.'),
    409: errorResponse('The link was not imported from short.io (`not_imported`).'),
  },
});

// PUT /api/links/{id}/history: the short.io click history of an
// imported link, replacing what an earlier import wrote.
export function registerHistoryRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(importLinkHistoryRoute, async (c) => {
    const result = await importLinkHistory(
      serviceContext(c),
      c.req.valid('param').id,
      c.req.valid('json'),
    );
    c.header('Cache-Control', 'no-store');
    return c.json(result, 200);
  });
}
